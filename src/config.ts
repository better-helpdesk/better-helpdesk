import type { DNSResolver } from 'mailauth';
import { z } from 'zod';

import type { DatabaseAdapter } from './db/adapter';
import type { AgentRole, ConversationContext } from './db/model';
import { createStore, type HelpdeskStore } from './db/store';
import type { HelpdeskEvent } from './events';
import type { RealtimeAdapter } from './realtime';
import {
  minimumWaitFor,
  type SlaClockFor,
  slaClockFor,
  targetHours,
} from './sla';

export type Locale = 'en' | 'de' | 'fr' | 'it';

/** Copy the host writes per language. English is required; a language left out shows the English text. */
export type Translated = { en: string } & Partial<Record<Locale, string>>;

export type HelpdeskUser = {
  id: string;
  email?: string | null;
  emailVerified?: boolean;
  name?: string | null;
  locale?: string | null;
  /** Shown to customers when this user answers as an agent. */
  image?: string | null;
};

export type HelpdeskOrg = { id: string; name?: string };

/** A link into the host's own tools, labelled per locale. */
export type HostLink = { label: Partial<Record<Locale, string>>; url: string };
/** `userId` is the host's own id for a customer it signed in; `null` for one who only emailed or wrote in. */
export type LinkContact = {
  id: string;
  name: string | null;
  email: string | null;
  userId: string | null;
};
/** `orgId` is the host's own id for the organization; `null` for a company an agent made. */
export type LinkCompany = {
  id: string;
  name: string;
  domain: string | null;
  orgId: string | null;
};

/** Who is calling. `orgs` must list only organizations the user is an active member of. */
export type Identity = {
  user: HelpdeskUser;
  orgs: HelpdeskOrg[];
  isAgent: boolean;
  /**
   * What an agent may do: `agent` works the queue, `supervisor` also gets
   * SLA notices and, once any supervisor exists, alone changes settings and
   * the team; `viewer` reads and changes nothing. Unset, an agent.
   */
  role?: AgentRole;
};

/** One of `priorities`: `low`, `normal`, `high` or `urgent` unless the host sets its own. */
export type Priority = string;

/** Hours to answer and to resolve, counted in `hours`, the policy's, the inbox's, or round the clock. */
/** Hours, or whole open days as `'2d'`: the same time on the second open day after the next opening. */
export type SlaDuration = number | `${number}d`;

export type SlaTarget = {
  respond?: SlaDuration;
  resolve?: SlaDuration;
  /** Time to answer each customer message after the first response, from that message. */
  reply?: SlaDuration;
  hours?: BusinessHours | 'always';
};

export type SlaPolicy = {
  hours?: BusinessHours | 'always';
  /**
   * The least a customer waits for an answer, in minutes round the clock from
   * when they began to wait. A reply written sooner is held until then.
   */
  minResponseMinutes?: number;
  targets: Partial<Record<Priority, SlaTarget>>;
};

export type SlaConfig = {
  /** A policy per tier. */
  tiers?: Record<string, SlaPolicy>;
  /** For a conversation whose tier has no policy, or that has none. */
  default?: SlaPolicy;
  /** The share of a target after which agents are warned; 0.8 by default. */
  warnAt?: number;
};

/** What `resolveTier` sees when a conversation opens. */
export type TierInput = {
  user: HelpdeskUser | null;
  orgId: string | null;
  email: string | null;
  inbox: string;
  context: ConversationContext;
};

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/**
 * When the team answers, as wall-clock spans per weekday in `timeZone`.
 * A span whose end is not after its start runs into the next day; `24:00` ends at midnight.
 */
export type BusinessHours = {
  timeZone: string;
  weekly: Partial<Record<(typeof DAY_KEYS)[number], [string, string][]>>;
  /** Whole days closed, such as public holidays, as `YYYY-MM-DD` in `timeZone`. */
  closed?: string[];
};

/** `hours` with more closed days; the same object when there are none to add. */
export function withClosed(
  hours: BusinessHours,
  extra: readonly string[]
): BusinessHours {
  return extra.length
    ? { ...hours, closed: [...(hours.closed ?? []), ...extra] }
    : hours;
}

/** A day as `YYYY-MM-DD`; checked to be a real date. */
export const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    d => new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d,
    'Not a calendar date'
  );

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const endTime = z.union([time, z.literal('24:00')]);
export const businessHours = z.object({
  timeZone: z.string().refine(zone => {
    try {
      // supportedValuesOf lists canonical names only, so an alias such as US/Eastern is checked by what it resolves to.
      const { timeZone } = new Intl.DateTimeFormat('en', {
        timeZone: zone,
      }).resolvedOptions();
      return (
        timeZone === 'UTC' ||
        Intl.supportedValuesOf('timeZone').includes(timeZone)
      );
    } catch {
      return false;
    }
  }, 'Unknown IANA time zone'),
  weekly: z
    .strictObject(
      Object.fromEntries(
        DAY_KEYS.map(d => [d, z.array(z.tuple([time, endTime])).optional()])
      )
    )
    .refine(
      weekly => Object.values(weekly).some(spans => spans?.length),
      'At least one open span'
    ),
  closed: z.array(calendarDate).max(1000).optional(),
});

export type InboxConfig = {
  /** What agents see instead of the key, per locale. */
  name?: Partial<Record<Locale, string>>;
  /** Anonymous visitors may open conversations here. */
  public?: boolean;
  /** Origins allowed to call the widget API cross-origin. */
  allowedOrigins?: string[];
  /** Email agents when a customer has waited this long; open hours only when `hours` is set. */
  reminderAfterHours?: number;
  /** Unset, reminders and the waiting colours count every hour, and the team is back on the next weekday. */
  hours?: BusinessHours;
  /** Priority new conversations start with, e.g. `high` for sales; one of `priorities`. */
  defaultPriority?: Priority;
  /**
   * Priorities a customer may pick on a ticket form, each with the text that
   * says what it means, and the tiers whose customers may pick one: unset,
   * every signed-in customer may. A visitor never picks one.
   */
  priorities?: {
    options: Partial<Record<Priority, Translated>>;
    tiers?: string[];
  };
  /** Widget header for this inbox, per locale. */
  title?: Partial<Record<Locale, string>>;
  /** What the widget promises about replies, per locale. */
  replyPromise?: Partial<Record<Locale, string>>;
  /** One qualifying question asked before the first message is sent. */
  qualify?: {
    label: Translated;
    options: {
      value: string;
      label: Translated;
      /** Short form for badges; `label` shows as its tooltip. */
      badge?: Translated;
    }[];
  };
  /** Linked under the first-message form, per locale. */
  privacyUrl?: Partial<Record<Locale, string>>;
  /**
   * Send a receipt when someone writes in; for inboxes whose people are not
   * signed in. With `verifyEmail`, a visitor's waits for their confirmation.
   */
  receipt?: boolean;
  /**
   * Visitors confirm their address in the widget with a code sent to it. It
   * then opens their conversations in any browser that confirms the same
   * address, but never those of a signed-in customer. Needs `public` and the
   * `email` adapter.
   */
  verifyEmail?: boolean;
  /**
   * False, and nobody writing in here can attach files, by widget or email,
   * even with `storage` set; agents still can. For a public inbox whose
   * visitors should not fill the host's bucket.
   */
  uploads?: boolean;
  /**
   * A page of yours with the widget on it. Set, someone an agent adds to a
   * conversation gets a `customer-added` email that links there.
   */
  widgetUrl?: string;
  /** Offered once someone has written, in the widget and the receipt; e.g. a meeting calendar. */
  bookingUrl?: string;
  /** The booking link in emails, e.g. through a redirect that counts clicks; `bookingUrl` when unset. */
  bookingLink?(reference: string): string;
};

export type HelpdeskEmail =
  | {
      /**
       * Someone gave this address in the widget of an inbox with `verifyEmail`.
       * It may not have been the reader: tell them to ignore the mail then,
       * and never to pass the code on.
       */
      kind: 'customer-code';
      to: string;
      locale: Locale;
      /** Six digits, good for at least ten minutes from now. */
      code: string;
    }
  | {
      kind: 'customer-reply';
      to: string;
      locale: Locale;
      reference: string;
      /** What the customer called it; absent while their address is unproven. */
      subject?: string;
      body: string;
      agentName: string;
      replyTo?: string;
      inReplyTo?: string;
      /**
       * When the conversation is resolved: links that let the customer rate it
       * from the email, each opening a page under `basePath` to confirm. On
       * the five-point scale, one per score, and `good` and `bad` are 5 and 1.
       */
      ratingLinks?: {
        good: string;
        bad: string;
        scores?: Record<1 | 2 | 3 | 4 | 5, string>;
      };
    }
  | {
      kind: 'customer-receipt';
      to: string;
      locale: Locale;
      reference: string;
      /** The one agent who answers, when there is only one; the receipt is signed by them. */
      responderName?: string;
      responderTitle?: string;
      responderAvatarUrl?: string;
      /**
       * Everyone who answers is away until then, back on `backOn`; ISO timestamps.
       * An inbox with `hours` sets `backOn` alone while it is closed.
       */
      awayUntil?: string;
      backOn?: string;
      bookingUrl?: string;
      replyTo?: string;
      /** When the team aims to answer by, from the SLA policy; ISO timestamp. */
      respondBy?: string;
    }
  | {
      /**
       * An agent added the reader to someone's conversation. It names neither
       * the subject nor anyone's words: they may not know of the helpdesk yet.
       * Sent for an inbox with `widgetUrl`.
       */
      kind: 'customer-added';
      to: string;
      locale: Locale;
      reference: string;
      /** The host's `teamName` in that language. */
      teamName?: string;
      /** `widgetUrl` with the conversation in it, where they read it. */
      url: string;
      /** Only an account in your app opens it, theirs or one they make with this address; else the link offers a code. */
      needsAccount: boolean;
      replyTo?: string;
    }
  | {
      kind: 'agent-new' | 'agent-reminder';
      to: string;
      locale: Locale;
      reference: string;
      subject: string;
      body: string;
      url: string;
      reopened?: boolean;
    }
  | {
      kind: 'agent-mention';
      to: string;
      locale: Locale;
      reference: string;
      subject: string;
      body: string;
      url: string;
      authorName: string;
    }
  | {
      kind: 'agent-sla';
      to: string;
      locale: Locale;
      reference: string;
      subject: string;
      body: string;
      url: string;
      target: 'response' | 'resolution' | 'reply';
      /** `warning` once the configured share of the target has passed, `breach` once it is missed. */
      stage: 'warning' | 'breach';
      /** The deadline; ISO timestamp. */
      due: string;
    };

export type StorageAdapter = {
  presignUpload(
    key: string,
    opts: { contentType: string; maxBytes: number }
  ): Promise<{ url: string; fields: Record<string, string> }>;
  /**
   * `inline` is true for an image that opens in a browser tab: sign it with
   * `Content-Disposition: inline`, and every other file with `attachment`.
   */
  presignDownload(
    key: string,
    filename: string,
    opts: { contentType: string; inline: boolean }
  ): Promise<string>;
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
};

export type HelpResult = { title: string; url: string; excerpt?: string };

export type AiAdapter = {
  generate<T>(input: {
    system: string;
    prompt: string;
    schema: z.ZodType<T>;
  }): Promise<T>;
};

/**
 * A captcha the widget shows to visitors before their first message, and the
 * server's check of the token it hands back. Any provider whose browser script
 * offers `render(element, { sitekey, callback })`, as Cloudflare Turnstile,
 * hCaptcha and reCAPTCHA v2 do, works through `client`.
 */
export type CaptchaAdapter = {
  client: {
    /** The provider's script, loaded for explicit rendering. */
    script: string;
    /** The global the script defines, such as `turnstile`, `hcaptcha` or `grecaptcha`. */
    global: string;
    siteKey: string;
  };
  /** Whether the provider accepts the token; called once per token. */
  verify(token: string, context: { ip: string | null }): Promise<boolean>;
  /** Who solves it: visitors without a session (the default), or every widget user. */
  for?: 'visitors' | 'everyone';
};

export type InboundMessage = {
  messageId: string;
  from: { address: string; name?: string };
  to: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references: string[];
  /** The From domain signed the message (aligned DKIM), and From is a single address. */
  verified: boolean;
  /** An out-of-office, a bounce or other mail no person wrote. */
  automated: boolean;
  attachments: { filename: string; contentType: string; content: Uint8Array }[];
};

export type CustomFieldDef = {
  key: string;
  label: Translated;
  type: 'text' | 'number' | 'date' | 'select';
  options?: string[];
};

export type HelpdeskConfig = {
  /** Where the helpdesk keeps its data: `postgresAdapter({ pool })` or another adapter. */
  db: DatabaseAdapter;
  /** Prefix of human-readable references, e.g. `DG` gives `DG-1042`. */
  referencePrefix: string;
  /**
   * Gives new conversations a random reference instead of the next number:
   * `#` is a digit, `X` a letter, and other capitals, digits and single
   * hyphens stand for themselves, so `###X-###X` gives `DG-321T-345S`.
   * Existing conversations keep the reference they have.
   */
  referenceFormat?: string;
  /** Who answers when more than one person does, e.g. "The Acme team"; the widget names the one person otherwise. */
  teamName?: Partial<Record<Locale, string>>;
  /** Role shown under an agent's name where they sign an email, by agent email. */
  agentTitles?: Record<string, Partial<Record<Locale, string>>>;
  /** Mount path of the route handler. */
  basePath?: string;
  /** Absolute URL of the agent UI, used in agent emails. */
  adminUrl: string;
  types?: string[];
  /**
   * The priorities, lowest first: `low`, `normal`, `high` and `urgent`
   * unless set. The two highest are shown in colour and make the inbox's
   * "High & urgent" switch. New conversations start at `normal` when the
   * list has it, else at the lowest, unless the inbox says otherwise.
   */
  priorities?: string[];
  /** Support tiers agents may set; unset, the keys of `sla.tiers`. */
  tiers?: string[];
  /** The tier a new conversation gets, from what the host knows about the customer; a throw leaves it unset. */
  resolveTier?(input: TierInput): string | null | Promise<string | null>;
  /** Response and resolution targets per tier and priority, tracked by the jobs run. */
  sla?: SlaConfig;
  /** Messages your team wrote once, sent when a page opens, reports an event, or a customer writes. */
  automatedMessages?: AutomatedMessage[];
  /** What agents and customers see instead of `low`, `normal`, `high` and `urgent`, such as P3 to P1. */
  priorityLabels?: Partial<Record<Priority, Translated>>;
  /** Customers rate a resolved conversation good or bad, or from 1 to 5. */
  ratingScale?: 2 | 5;
  inboxes: Record<string, InboxConfig>;
  identify(request: Request): Promise<Identity | null>;
  /**
   * Signs `x-helpdesk-identity` tokens (HS256 JWT) that a host on another origin
   * mints for its signed-in users; consulted only when `identify` returns null.
   */
  identityTokenSecret?: string;
  resolveContext?(externalOrgId: string): Promise<Record<string, string>>;
  /** Links into the host's own tools for a customer (its admin, Stripe, a CRM), shown with the contact and company. */
  links?(
    contact: LinkContact | null,
    company: LinkCompany | null
  ): HostLink[] | Promise<HostLink[]>;
  /** Names for orgs `identify` returned without one; asked only when shown or stored. */
  orgNames?(externalOrgIds: string[]): Promise<Record<string, string>>;
  storage?: StorageAdapter;
  email?: { send(message: HelpdeskEmail): Promise<void> };
  /** Reply-To address that threads a customer's email reply into a conversation. */
  replyToAddress?(reference: string): string;
  /**
   * Accept raw emails POSTed to `{basePath}/inbound/` with this bearer secret,
   * from any relay that can forward a message to a URL.
   */
  inboundWebhookSecret?: string;
  /** DNS lookups for DKIM keys; the system resolver when unset. */
  dnsResolver?: DNSResolver;
  /** Inbox that inbound email lands in. */
  inboundInbox?: string;
  help?: { search(query: string, locale: Locale): Promise<HelpResult[]> };
  ai?: AiAdapter;
  /**
   * Told about each new conversation, message and agent change once it is
   * stored. Awaited inside the request, so keep it fast or enqueue; what it
   * throws is logged, never returned to the caller.
   */
  onEvent?(event: HelpdeskEvent): Promise<void>;
  /**
   * Pushes changes to open widgets and agent UIs over `widget/events` and
   * `agent/events`, so a reply shows without waiting for the next poll.
   * Unset, both routes answer 404 and the clients poll alone.
   */
  realtime?: RealtimeAdapter;
  /** Bearer secret for `POST {basePath}/jobs`. */
  jobsSecret?: string;
  /** The caller's address as your proxy reports it; the default takes the last X-Forwarded-For hop. */
  clientIp?(request: Request): string | null;
  leadStages?: string[];
  dealStages?: string[];
  customFields?: Partial<
    Record<'contact' | 'company' | 'deal', CustomFieldDef[]>
  >;
  /**
   * Parts of the agent UI a team does without, each on unless set to
   * `false`: the agent UI hides the section and what leads to it, and the
   * section's `agent/*` routes answer 404.
   */
  features?: Partial<Record<Feature, boolean>>;
  /** Delete resolved conversations this many days after resolution. */
  retentionDays?: number;
  maxAttachmentBytes?: number;
  /** Anonymous posts allowed per IP per hour. */
  anonymousRateLimit?: number;
  /**
   * The invisible check on a visitor's first message: the widget's form must
   * have been open at least `minSeconds` (3 by default), proven by a token
   * the server signed when it opened. `false` turns it off.
   */
  botProtection?: { minSeconds?: number } | false;
  captcha?: CaptchaAdapter;
  /** Conversations, messages and uploads a signed-in customer may start per hour. */
  customerRateLimit?: number;
};

export const DEFAULT_TYPES = ['question', 'bug', 'feature', 'lead'];
export {
  AI_FEATURES,
  type AiFeature,
  type AiSettings,
} from './ai-features';

export const STATUSES = ['open', 'pending', 'resolved'] as const;
export const DEFAULT_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const DEFAULT_LEAD_STAGES = ['lead', 'qualified', 'customer', 'churned'];
export const DEFAULT_DEAL_STAGES = [
  'new',
  'qualified',
  'proposal',
  'won',
  'lost',
];

export const FEATURES = ['deals', 'canned', 'overview'] as const;
export type Feature = (typeof FEATURES)[number];

/**
 * What the helpdesk knows of someone: nothing, an address they typed, one they
 * confirmed with a code, or the host's word for who they are.
 */
export type Audience = 'anonymous' | 'email' | 'confirmed' | 'signed-in';

/** Those who are who they say. */
export const PROVEN: Audience[] = ['confirmed', 'signed-in'];

/** A message the team wrote once, sent when something happens. */
export type AutomatedMessage = {
  /** Kept on every message it sends and shown to agents, such as `pricing-greeting`. */
  id: string;
  /** Who it is for; everyone unless set. */
  who?: Audience[];
  /** Only for people who are signed in or confirmed their address. */
  tiers?: string[];
  inboxes?: string[];
  /** How many messages the person has written, the one that triggered it included. */
  written?: { min?: number; max?: number };
  text: Translated;
} & (
  | {
      /**
       * Shows beside the launcher: some seconds after a page was opened, or
       * once the page calls `report(event)` on the widget. `path` is the whole
       * path, or a regular expression the visitor's browser runs on it.
       */
      on:
        | { page: { path?: string | RegExp; afterSeconds?: number } }
        | { event: string };
      /** How often one browser shows it. */
      once: 'visit' | 'person' | { days: number };
    }
  | {
      /** Follows a message the customer wrote in the widget, in the conversation. Nobody can write there without an address. */
      on: 'message';
      once: 'conversation' | 'person' | { days: number };
    }
);

export type ResolvedConfig = HelpdeskConfig & {
  store: HelpdeskStore;
  basePath: string;
  types: string[];
  priorities: string[];
  defaultPriority: string;
  tiers: string[];
  automatedMessages: AutomatedMessage[];
  ratingScale: 2 | 5;
  slaClock: SlaClockFor;
  /** The least wait of a conversation's policy, in milliseconds; 0 for none. */
  minimumWait(conversation: { tier: string | null }): number;
  leadStages: string[];
  dealStages: string[];
  features: Record<Feature, boolean>;
  maxAttachmentBytes: number;
  anonymousRateLimit: number;
  customerRateLimit: number;
  /** Seconds a visitor's form must be open; `null` when the check is off. */
  formMinSeconds: number | null;
  /** The days the team closed in the agent UI's settings, kept current by the service. */
  teamClosed: string[];
  /** An inbox's hours with the team's closed days added; undefined when it has none. */
  hoursOf(inbox: string): BusinessHours | undefined;
  /** Whether people writing in on this inbox may attach files. */
  customerUploads(inbox: string): boolean;
};

const webUrl = (value: string) =>
  URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);

const REFERENCE_FORMAT = /^(?=.{1,32}$)(?=.*[#X])[A-Z\d#]+(?:-[A-Z\d#]+)*$/;

export function resolveConfig(config: HelpdeskConfig): ResolvedConfig {
  // Every signed-in user holds a token signed with it, so a short one can be
  // guessed offline and used to sign in as anyone.
  if (
    config.identityTokenSecret !== undefined &&
    Buffer.byteLength(config.identityTokenSecret) < 32
  ) {
    throw new Error(
      'identityTokenSecret needs 32 bytes or more; generate one with `openssl rand -base64 32`'
    );
  }
  for (const [key, inbox] of Object.entries(config.inboxes)) {
    if (inbox.verifyEmail && !(inbox.public && config.email)) {
      throw new Error(
        `Inbox ${key} has verifyEmail, which needs ${inbox.public ? 'the email adapter to send the code' : 'public: true, since only visitors confirm an address'}`
      );
    }
    if (inbox.widgetUrl !== undefined && !webUrl(inbox.widgetUrl)) {
      throw new Error(
        `Inbox ${key} has a widgetUrl that is no absolute http(s) URL`
      );
    }
    if (!inbox.hours) continue;
    const parsed = businessHours.safeParse(inbox.hours);
    if (!parsed.success)
      throw new Error(
        `Invalid hours for inbox ${key}: ${z.prettifyError(parsed.error)}`
      );
  }
  if (config.sla) {
    const parsed = slaConfig.safeParse(config.sla);
    if (!parsed.success) {
      throw new Error(`Invalid sla: ${z.prettifyError(parsed.error)}`);
    }
  }
  if (
    config.referenceFormat !== undefined &&
    !REFERENCE_FORMAT.test(config.referenceFormat)
  ) {
    throw new Error(
      `Invalid referenceFormat ${JSON.stringify(config.referenceFormat)}: use # for a digit and X for a letter, such as "###X-###X", with other capitals, digits and single hyphens as they are, up to 32 characters`
    );
  }
  const priorities = config.priorities ?? DEFAULT_PRIORITIES;
  const list = priorityList.safeParse(priorities);
  if (!list.success) {
    throw new Error(`Invalid priorities: ${z.prettifyError(list.error)}`);
  }
  // Every priority named elsewhere in the config must be one of the list.
  const known = (where: string, names: string[]) => {
    const unknown = names.filter(name => !priorities.includes(name));
    if (unknown.length > 0) {
      throw new Error(
        `${where} names priorities that are not in priorities: ${unknown.join(', ')}`
      );
    }
  };
  for (const [key, inbox] of Object.entries(config.inboxes)) {
    known(`Inbox ${key}`, [
      ...(inbox.defaultPriority ? [inbox.defaultPriority] : []),
      ...Object.keys(inbox.priorities?.options ?? {}),
    ]);
  }
  known('priorityLabels', Object.keys(config.priorityLabels ?? {}));
  for (const [tier, policy] of [
    ...Object.entries(config.sla?.tiers ?? {}),
    ...(config.sla?.default ? [['default', config.sla.default] as const] : []),
  ]) {
    known(`sla policy ${tier}`, Object.keys(policy.targets));
  }
  const tiers = config.tiers ?? Object.keys(config.sla?.tiers ?? {});
  const automated = automatedMessages.safeParse(config.automatedMessages ?? []);
  if (!automated.success) {
    throw new Error(
      `Invalid automatedMessages: ${z.prettifyError(automated.error)}`
    );
  }
  for (const rule of automated.data) {
    const unknown = [
      ...(rule.inboxes ?? []).filter(k => !Object.hasOwn(config.inboxes, k)),
      ...(rule.tiers ?? []).filter(tier => !tiers.includes(tier)),
    ];
    if (unknown.length > 0) {
      throw new Error(
        `Automated message ${rule.id} names an inbox or a tier that is not in the config: ${unknown.join(', ')}`
      );
    }
  }
  const resolved: ResolvedConfig = {
    ...config,
    store: undefined as unknown as HelpdeskStore,
    basePath: (config.basePath ?? '/api/helpdesk').replace(/\/$/, ''),
    types: config.types ?? DEFAULT_TYPES,
    priorities,
    defaultPriority: priorities.includes('normal')
      ? 'normal'
      : (priorities[0] as string),
    tiers,
    automatedMessages: config.automatedMessages ?? [],
    ratingScale: config.ratingScale ?? 2,
    slaClock: () => null,
    minimumWait: minimumWaitFor(config),
    leadStages: config.leadStages ?? DEFAULT_LEAD_STAGES,
    dealStages: config.dealStages ?? DEFAULT_DEAL_STAGES,
    features: Object.fromEntries(
      FEATURES.map(f => [f, config.features?.[f] !== false])
    ) as Record<Feature, boolean>,
    maxAttachmentBytes: config.maxAttachmentBytes ?? 10 * 1024 * 1024,
    anonymousRateLimit: config.anonymousRateLimit ?? 20,
    formMinSeconds:
      config.botProtection === false
        ? null
        : (config.botProtection?.minSeconds ?? 3),
    customerRateLimit: config.customerRateLimit ?? 60,
    teamClosed: [],
    hoursOf: inbox => {
      const hours = Object.hasOwn(config.inboxes, inbox)
        ? config.inboxes[inbox]?.hours
        : undefined;
      return hours && withClosed(hours, resolved.teamClosed);
    },
    customerUploads: inbox =>
      Boolean(config.storage) &&
      (Object.hasOwn(config.inboxes, inbox)
        ? config.inboxes[inbox]?.uploads !== false
        : true),
  };
  // The store starts and pauses the clocks itself, so every status change keeps them right.
  resolved.slaClock = slaClockFor(resolved);
  resolved.store = createStore(config.db, {
    slaClock: resolved.slaClock,
    minimumWait: resolved.minimumWait,
    priorities,
    defaultPriority: resolved.defaultPriority,
    referenceFormat: config.referenceFormat,
  });
  return resolved;
}

const days = z.strictObject({ days: z.int().min(1).max(3650) });
const audience = z.enum(['anonymous', 'email', 'confirmed', 'signed-in']);
const promptText = z.string().trim().min(1).max(280);
const automatedMessage = z.strictObject({
  id: z.string().regex(/^[a-z\d][a-z\d-]{0,63}$/i),
  who: z.array(audience).min(1).optional(),
  tiers: z.array(z.string()).min(1).optional(),
  inboxes: z.array(z.string()).min(1).optional(),
  written: z
    .strictObject({
      min: z.int().min(0).optional(),
      max: z.int().min(0).optional(),
    })
    .refine(({ min = 0, max = min }) => min <= max, {
      message: 'min is more than max',
    })
    .optional(),
  text: z.strictObject({
    en: promptText,
    de: promptText.optional(),
    fr: promptText.optional(),
    it: promptText.optional(),
  }),
});
const automatedMessages = z
  .array(
    z.union([
      automatedMessage.extend({
        on: z.union([
          z.strictObject({
            page: z.strictObject({
              path: z
                .union([
                  z.string().startsWith('/'),
                  // Either flag makes a match depend on the one before it.
                  z.instanceof(RegExp).refine(r => !/[gy]/.test(r.flags), {
                    message: 'path takes no g or y flag',
                  }),
                ])
                .optional(),
              afterSeconds: z.int().min(0).max(3600).optional(),
            }),
          }),
          z.strictObject({ event: z.string().min(1).max(100) }),
        ]),
        once: z.union([z.enum(['visit', 'person']), days]),
      }),
      automatedMessage.extend({
        on: z.literal('message'),
        who: z
          .array(audience.exclude(['anonymous']))
          .min(1)
          .optional(),
        once: z.union([z.enum(['conversation', 'person']), days]),
      }),
    ])
  )
  .refine(rules => new Set(rules.map(r => r.id)).size === rules.length, {
    message: 'Every automated message needs an id of its own',
  })
  .refine(
    rules =>
      rules.every(
        r => !r.tiers || (r.who ?? []).every(w => PROVEN.includes(w))
      ),
    {
      message:
        'tiers is for people who are signed in or confirmed their address, not for who: anonymous or email',
    }
  );

const priorityList = z
  .array(z.string().trim().min(1).max(50))
  .min(1)
  .refine(list => new Set(list).size === list.length, 'No repeats');

const hoursOrAlways = z.union([businessHours, z.literal('always')]).optional();
const slaDuration = z.custom<SlaDuration>(
  v =>
    (typeof v === 'number' && Number.isFinite(v) && v > 0) ||
    (typeof v === 'string' && /^[1-9]\d{0,2}d$/.test(v)),
  'Hours as a positive number, or whole days such as "1d"'
);
const slaTarget = z
  .object({
    respond: slaDuration.optional(),
    resolve: slaDuration.optional(),
    reply: slaDuration.optional(),
    hours: hoursOrAlways,
  })
  .refine(
    t =>
      t.respond !== undefined ||
      t.resolve !== undefined ||
      t.reply !== undefined,
    { message: 'A target needs respond, resolve or reply' }
  );
const slaPolicy = z
  .object({
    hours: hoursOrAlways,
    minResponseMinutes: z.number().int().min(1).max(10_080).optional(),
    targets: z.record(z.string(), slaTarget),
  })
  .refine(
    ({ minResponseMinutes = 0, targets }) =>
      Object.values(targets).every(t =>
        [t.respond, t.resolve, t.reply].every(
          target =>
            target === undefined ||
            minResponseMinutes / 60 <= targetHours(target, new Date(0), null)
        )
      ),
    { message: 'minResponseMinutes is longer than a target of the same policy' }
  );
const slaConfig = z.object({
  tiers: z.record(z.string().min(1).max(100), slaPolicy).optional(),
  default: slaPolicy.optional(),
  warnAt: z.number().gt(0).lt(1).optional(),
});
