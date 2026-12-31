import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import {
  AI_FEATURES,
  type AiFeature,
  type AiSettings,
  calendarDate,
  type Feature,
  type Locale,
  STATUSES,
} from './config';
import { clock } from './db/adapter';
import type { Channel } from './db/model';
import {
  type Agent,
  type Attachment,
  type Company,
  type Contact,
  type Conversation,
  type Message,
  UNAUDITED,
} from './db/store';
import { formatReference, isInlineImage } from './domain';
import { emitUpdated } from './events';
import { toInbound } from './inbound/parse';
import { fromDomainSigned } from './inbound/verify';
import { eventStream, publishChange, type RealtimeChange } from './realtime';
import { plainText } from './rich';
import {
  ATTACHMENT_TYPES,
  type ClosedDay,
  type Customer,
  type Helpdesk,
  HelpdeskError,
  MAX_ADDRESS,
  MAX_ATTACHMENTS,
} from './service';
import { sourceOf } from './source';
import { translator } from './ui/i18n';
import { clip } from './ui/rich';

type Params = {
  id: string;
  attachmentId: string;
  messageId: string;
  contactId: string;
};
type Route = {
  method: string;
  pattern: RegExp;
  keys: string[];
  run: (ctx: {
    request: Request;
    params: Params;
    url: URL;
    body: () => Promise<unknown>;
  }) => Promise<Response>;
};

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] ?? c
  );

/** A small page of its own, for links opened from an email; with `button`, a form that posts back to the same URL. */
function page(locale: Locale, status: number, text: string, button?: string) {
  const form = button
    ? `<form method="post"><button type="submit">${escapeHtml(button)}</button></form>`
    : '';
  return new Response(
    `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(text)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#0c2034}button{font:inherit;padding:.6rem 1.2rem;border:0;border-radius:8px;background:#0c2034;color:#f0f4f8;cursor:pointer}</style></head><body><p>${escapeHtml(text)}</p>${form}</body></html>`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        // The URL carries the signature.
        'referrer-policy': 'no-referrer',
        'content-security-policy': "frame-ancestors 'none'",
        'x-frame-options': 'DENY',
      },
    }
  );
}

const json = (data: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...headers,
    },
  });

const uuid = z.uuid();
/** When an agent wants a reply to go out. The limit catches a year typed wrong. */
const sendTime = z.iso
  .datetime({ offset: true })
  .transform(v => new Date(v))
  .refine(d => d.getTime() > Date.now(), 'Must be in the future')
  .refine(
    d => d.getTime() < Date.now() + 366 * 86_400_000,
    'Must be within a year'
  );
const previewOf = (body: string | undefined, length: number) =>
  body
    ? clip(plainText(body.slice(0, 2000)).replace(/\s+/g, ' '), length)
    : null;
/** What the widget says after a first message, per locale; `{email}` and `{reference}` are filled in. */
type ConfirmationSetting = Partial<Record<Locale, string>>;
/** What the widget says before anyone writes. A language has a version once it has a title or a text. */
type NoticeSetting = {
  enabled: boolean;
  until: string | null;
  /** Empty for every inbox. */
  inboxes: string[];
  title: Partial<Record<Locale, string>>;
  text: Partial<Record<Locale, string>>;
};
const perLocale = (max: number) => {
  const text = z.string().trim().max(max).optional();
  return z.object({ en: text, de: text, fr: text, it: text });
};
const MAX_TAGS = 50;
const MAX_VIEWS = 50;
/** The inbox filters a saved view keeps, in the order it stores them. */
const VIEW_FILTERS = [
  'inbox',
  'status',
  'assignee',
  'q',
  'tag',
  'sort',
  'priority',
  'days',
  'tier',
  'channel',
];
export const CHANNELS: Channel[] = ['widget', 'email', 'agent', 'api'];
/** Agent writes a viewer may still make: their own away time, read marks and saved views. */
const VIEWER_WRITES = new Set([
  'me',
  'notifications/seen',
  'views',
  'views/:id',
]);
/** Once the host hands out roles, these are a supervisor's alone. */
const SUPERVISOR_ONLY = new Set(['PUT settings', 'DELETE agents/:id']);
// A message is at most 20,000 characters; this leaves room for its context.
const MAX_JSON_BYTES = 256 * 1024;
const MAX_INBOUND_BYTES = 25 * 1024 * 1024;
const MAX_INBOUND_HEADER_BYTES = 64 * 1024;

export function createHandler(support: Helpdesk) {
  const { config, store } = support;
  const routes: Route[] = [];
  const ownOrigin = new URL(config.adminUrl).origin;
  const allowedOrigins = new Set(
    Object.values(config.inboxes).flatMap(i => i.allowedOrigins ?? [])
  );

  const define: RouteDefiner = (method, path, run) => {
    const keys: string[] = [];
    const pattern = new RegExp(
      `^${path.replace(/:(\w+)/g, (_, key) => {
        keys.push(key);
        return '([^/]+)';
      })}/?$`
    );
    routes.push({ method, pattern, keys, run });
  };

  const customerView = (
    customer: Customer,
    c: Conversation,
    /** The last public word of a person in it, where the caller has it. */
    last?: Message
  ) => ({
    id: c.id,
    reference: support.reference(c),
    subject: c.subject,
    type: c.type,
    kind: c.kind,
    // In the customer's terms: who holds the ball.
    status:
      c.status === 'resolved'
        ? 'resolved'
        : c.waitingSince
          ? 'open'
          : 'pending',
    inbox: c.inbox,
    uploads: config.customerUploads(c.inbox),
    sharedWithCompany: c.sharedWithCompany,
    own: c.contactId === customer.contact?.id,
    lastMessageAt: c.lastMessageAt,
    unread:
      c.contactId === customer.contact?.id &&
      (!c.customerSeenAt || c.customerSeenAt < c.lastMessageAt) &&
      // An answer can arrive while a later message still waits for its own.
      (c.waitingSince === null || last?.authorType === 'agent'),
    rating: c.rating,
    ratingScore: c.ratingScore,
    merged: c.mergedIntoId !== null,
    // When the team aims to answer by: first, then each later message.
    respondBy: c.firstRespondedAt ? c.replyBy : c.respondBy,
    typing: Boolean(c.agentTypingUntil && c.agentTypingUntil > clock()),
    // The newest message an agent has opened the thread on; the widget shows "Seen" from it.
    agentSeenAt: c.agentSeenAt,
    createdAt: c.createdAt,
  });

  /** A conversation its customer cannot read any more: as it was when they opened it. */
  const lockedView = (customer: Customer, c: Conversation) => ({
    ...customerView(customer, {
      ...c,
      status: 'open',
      waitingSince: c.createdAt,
      lastMessageAt: c.createdAt,
      customerSeenAt: c.createdAt,
      firstRespondedAt: null,
      respondBy: null,
      rating: null,
      ratingScore: null,
      agentTypingUntil: null,
      agentSeenAt: null,
    }),
    locked: true,
    preview: null,
    lastFromSupport: false,
  });

  /** Another language is better than silence, so it comes with the one it is in. */
  const noticeFor = async (inbox: string, locale: Locale) => {
    const notice = await store.getSetting<NoticeSetting>('notice');
    if (
      !notice?.enabled ||
      (notice.until && new Date(notice.until) <= clock()) ||
      (notice.inboxes.length > 0 && !notice.inboxes.includes(inbox))
    )
      return null;
    const { title, text } = notice;
    const lang = ([locale, 'en', 'de', 'fr', 'it'] as const).find(
      l => title[l] || text[l]
    );
    return lang
      ? { lang, title: title[lang] ?? '', text: text[lang] ?? '' }
      : null;
  };

  // Widget ------------------------------------------------------------------

  define('GET', 'widget/session', async ({ request, url }) => {
    const customer = await support.resolveCustomer(request, { create: false });
    const visible = await support.listVisible(customer);
    const last = await store.lastMessages(visible.map(c => c.id));
    // Asked last: a merge since the first look may have moved someone else's
    // words into what `last` holds.
    const closed = await support.listLocked(customer);
    const conversations = visible.filter(c => !closed.some(l => l.id === c.id));
    const locked = closed.filter(c => c.contactId === customer.contact?.id);
    const key = url.searchParams.get('inbox') ?? '';
    const inbox = Object.hasOwn(config.inboxes, key)
      ? config.inboxes[key]
      : undefined;
    const team = (await store.recentAgents(3)).flatMap(a =>
      a.name
        ? [{ name: a.name, initials: initials(a.name), avatarUrl: a.avatarUrl }]
        : []
    );
    const awayUntil = await support.teamAwayUntil();
    const locale = support.toLocale(url.searchParams.get('locale'));
    const confirmation =
      await store.getSetting<ConfirmationSetting>('confirmation');
    // The widget names the organization it files under; else the first one.
    const org = url.searchParams.get('org');
    const orgId =
      customer.identity?.orgs.find(o => o.id === org)?.id ??
      customer.identity?.orgs[0]?.id ??
      null;
    // A visitor who typed an address wrote something with it. One without a
    // conversation came by an invitation, whose link may have been passed on:
    // whom it is for stays unsaid until they prove to be that person.
    const known =
      customer.identity ||
      customer.visitor?.confirmed ||
      conversations.length + locked.length > 0
        ? customer.contact
        : null;
    let asked: Promise<string | null> | undefined;
    const tier = () => {
      asked ??= support.resolveTier({
        user: customer.identity?.user ?? null,
        orgId,
        // Someone signed in who never wrote has no contact yet.
        email: known?.email ?? customer.identity?.user.email ?? null,
        inbox: key,
        context: {},
      });
      return asked;
    };
    return json({
      // Agents using the widget in the host app see what waits in their inbox.
      agent: customer.identity?.isAgent
        ? {
            waiting: await store.countWaiting(),
            url: `${config.adminUrl.replace(/\/$/, '')}/conversations/`,
          }
        : null,
      awayUntil: awayUntil?.toISOString() ?? null,
      nextOpening: support.reopensAt(key, awayUntil)?.toISOString() ?? null,
      confirmation: confirmation?.[locale] || null,
      notice: inbox ? await noticeFor(key, locale) : null,
      inbox: inbox
        ? {
            title: inbox.title ?? null,
            replyPromise: inbox.replyPromise ?? null,
            privacyUrl: inbox.privacyUrl?.[locale] ?? null,
            qualify: inbox.qualify ?? null,
            priorities: support.offeredPriorities(
              key,
              customer.identity,
              inbox.priorities && customer.identity ? await tier() : null
            ),
            bookingUrl: inbox.bookingUrl ?? null,
          }
        : null,
      prompts: inbox
        ? await support.promptsFor(customer, key, locale, tier)
        : [],
      priorityLabels: config.priorityLabels ?? {},
      ratingScale: config.ratingScale,
      team,
      teamName: config.teamName?.[locale] ?? null,
      identified: Boolean(customer.identity),
      name: customer.identity?.user.name ?? known?.name ?? null,
      email: customer.identity?.user.email ?? known?.email ?? null,
      // Set where a visitor confirms their address; never for the host's users.
      verify:
        inbox?.verifyEmail && !customer.identity
          ? {
              confirmed: customer.visitor?.confirmed ?? false,
              pending: await support.codePending(customer),
            }
          : null,
      orgs: await support.namedOrgs(customer.identity),
      types: config.types,
      help: Boolean(config.help),
      uploads: config.customerUploads(key),
      realtime: Boolean(config.realtime),
      captcha:
        config.captcha &&
        (config.captcha.for === 'everyone' || !customer.identity)
          ? config.captcha.client
          : null,
      conversations: [
        ...conversations.map(c => ({
          ...customerView(customer, c, last.get(c.id)),
          preview: previewOf(last.get(c.id)?.body, 140),
          lastFromSupport: last.get(c.id)?.authorType === 'agent',
        })),
        ...locked.map(c => lockedView(customer, c)),
      ].sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime()),
    });
  });

  // Every change in the helpdesk passes each customer's stream, so what they
  // may see is remembered for a minute rather than read for every one.
  define('GET', 'widget/events', async ({ request }) => {
    if (!config.realtime) throw new HelpdeskError(404, 'Not found');
    const customer = await support.resolveCustomer(request, { create: false });
    if (
      !customer.contact &&
      customer.companies.length === 0 &&
      // An agent may have added them by the address the host vouches for.
      !customer.identity?.user.emailVerified
    ) {
      throw new HelpdeskError(401, 'Unauthenticated');
    }
    const seen = new Map<string, { ok: boolean; at: number }>();
    const check = async (change: RealtimeChange) => {
      if (change.internal || change.by === 'customer') return false;
      const known = seen.get(change.conversationId);
      // A change to the conversation may be their own removal.
      const mayBeRemoval = change.kind === 'conversation';
      if (known && !mayBeRemoval && Date.now() - known.at < 60_000)
        return known.ok;
      const conversation = await store.getConversation(change.conversationId);
      const ok = Boolean(
        conversation && (await support.canCustomerSee(customer, conversation))
      );
      seen.set(change.conversationId, { ok, at: Date.now() });
      // The removal is the last they hear of it, so an open thread closes.
      return ok || Boolean(mayBeRemoval && known?.ok);
    };
    // One after the other: none arrives before an earlier one, and no answer
    // from before a removal is remembered after it.
    let turn: Promise<unknown> = Promise.resolve();
    const visible = (change: RealtimeChange) => {
      const answer = turn.then(() => check(change));
      turn = answer.catch(() => {});
      return answer;
    };
    return eventStream(config.realtime, { request, visible });
  });

  // Asked when a form opens; see `formToken` in the service.
  define('GET', 'widget/form', async () =>
    json({
      token: await support.formToken(),
      minSeconds: config.formMinSeconds ?? 0,
    })
  );

  const address = z.email().max(MAX_ADDRESS).optional();

  define('POST', 'widget/code', async ({ request, body }) => {
    const data = z
      .object({ inbox: z.string(), email: address })
      .parse(await body());
    await support.sendCode(request, data.inbox, data.email);
    return json({ ok: true });
  });

  define('POST', 'widget/code/confirm', async ({ request, body }) => {
    const data = z
      .object({
        inbox: z.string(),
        code: z.string().regex(/^\d{6}$/),
        email: address,
      })
      .parse(await body());
    await support.confirmCode(request, data.inbox, data.code, data.email);
    return json({ ok: true });
  });

  define('POST', 'widget/invitation', async ({ request, body }) => {
    const data = z
      .object({ conversation: uuid, invitation: z.string().max(200) })
      .parse(await body());
    return json(
      await support.acceptInvitation(
        request,
        data.conversation,
        data.invitation
      )
    );
  });

  define('PATCH', 'widget/contact', async ({ request, body }) => {
    const data = z
      .object({ inbox: z.string(), name: z.string().trim().max(200) })
      .parse(await body());
    await support.renameVisitor(request, data.inbox, data.name);
    return json({ ok: true });
  });

  define('POST', 'widget/conversations', async ({ request, body }) => {
    const { conversation, visitorToken } = await support.createConversation(
      request,
      await body(),
      'widget'
    );
    return json(
      {
        conversation: conversation
          ? { id: conversation.id, reference: support.reference(conversation) }
          : null,
        visitorToken,
      },
      201
    );
  });

  define('GET', 'widget/conversations/:id', async ({ request, params }) => {
    const customer = await support.resolveCustomer(request, {
      create: false,
    });
    const conversation = await support.requireVisible(customer, params.id);
    const messages = await store.listMessages(conversation.id, {
      includeInternal: false,
    });
    // A file on an internal note is the agents' alone, as the note is.
    const shown = new Set(messages.map(m => m.message.id));
    const files = (await store.listAttachments(conversation.id)).filter(
      f => !f.messageId || shown.has(f.messageId)
    );
    // A merge since the first look may have moved someone else's words in.
    await support.requireVisible(customer, params.id);
    return json({
      conversation: {
        ...customerView(customer, conversation),
        mergedInto: await support.goesOnIn(customer, conversation),
      },
      messages: messages.map(m => ({
        id: m.message.id,
        author: m.message.authorType,
        name:
          m.message.authorType === 'agent'
            ? (m.agentName ?? null)
            : (m.contactName ?? null),
        own:
          m.message.authorType === 'contact' &&
          m.message.contactId === customer.contact?.id,
        automated: m.message.automation !== null,
        body: m.message.body,
        createdAt: m.message.createdAt,
      })),
      attachments: files.map(f => ({
        id: f.id,
        messageId: f.messageId,
        filename: f.filename,
        contentType: f.contentType,
        size: f.size,
      })),
    });
  });

  define(
    'POST',
    'widget/conversations/:id/messages',
    async ({ request, params, body }) => {
      // First: a merge while it arrives may take the conversation away.
      const input = await body();
      let customer = await support.resolveCustomer(request, {
        create: false,
      });
      const conversation = await support.requireVisible(customer, params.id);
      // A teammate who reads a shared thread before ever writing to support
      // has no contact yet; one is made only once the thread is visible.
      if (!customer.contact && customer.identity) {
        customer = await support.resolveCustomer(request, { create: true });
      }
      // A reply may be only files, as an emailed one already can be.
      const data = z
        .object({
          body: z.string().trim().max(20_000).default(''),
          attachments: z.array(uuid).max(MAX_ATTACHMENTS).default([]),
        })
        .refine(d => d.body || d.attachments.length > 0, {
          message: 'A reply needs text or a file',
          path: ['body'],
        })
        .parse(input);
      if (
        data.attachments.length > 0 &&
        conversation.contactId !== customer.contact?.id
      ) {
        throw new HelpdeskError(403, 'Only the author can attach files');
      }
      const message = await support.addCustomerMessage(
        request,
        customer,
        conversation,
        data.body,
        await stagedUploads(conversation, data.attachments)
      );
      return json({ id: message.id }, 201);
    }
  );

  define(
    'POST',
    'widget/conversations/:id/typing',
    async ({ request, params }) => {
      const customer = await support.resolveCustomer(request, {
        create: false,
      });
      await support.customerTyping(
        customer,
        await support.requireVisible(customer, params.id)
      );
      return json({ ok: true });
    }
  );

  define(
    'PATCH',
    'widget/conversations/:id',
    async ({ request, params, body }) => {
      const input = await body();
      const customer = await support.resolveCustomer(request, {
        create: false,
      });
      const conversation = await support.requireVisible(customer, params.id);
      if (conversation.contactId !== customer.contact?.id) {
        throw new HelpdeskError(403, 'Only the author can change this');
      }
      const data = z
        .object({
          sharedWithCompany: z.boolean().optional(),
          status: z.literal('resolved').optional(),
        })
        .refine(d => d.sharedWithCompany !== undefined || d.status, {
          message: 'Nothing to change',
        })
        .parse(input);
      if (data.sharedWithCompany !== undefined) {
        if (data.sharedWithCompany && !conversation.companyId) {
          throw new HelpdeskError(400, 'Conversation has no organization');
        }
        // An agent may have linked the thread to a company its author never proved membership of.
        if (
          data.sharedWithCompany &&
          !customer.companies.some(c => c.id === conversation.companyId)
        ) {
          throw new HelpdeskError(403, 'Not a member of that organization');
        }
        // An agent may move the thread between the check above and this write.
        if (
          conversation.companyId &&
          !(await store.setSharing(
            conversation.id,
            conversation.companyId,
            data.sharedWithCompany
          ))
        ) {
          throw new HelpdeskError(409, 'Conversation moved');
        }
      }
      // A repeat would move resolvedAt and with it the retention deadline.
      if (data.status && conversation.status !== 'resolved') {
        const { changes } = await store.updateConversations(
          [conversation.id],
          current =>
            current.status === 'resolved'
              ? {}
              : {
                  status: 'resolved',
                  resolvedAt: clock(),
                  waitingSince: null,
                  snoozedUntil: null,
                  // A held reply still arrives, and must not reopen it.
                  ...(current.heldUntil && {
                    heldStatus: 'resolved',
                    heldStatusBy: null,
                  }),
                }
        );
        for (const { before, updated, patch } of changes) {
          await emitUpdated(config, before, updated, patch, null, 'customer');
        }
      }
      return json({ ok: true });
    }
  );

  define(
    'POST',
    'widget/conversations/:id/rating',
    async ({ request, params, body }) => {
      const input = await body();
      const customer = await support.resolveCustomer(request, {
        create: false,
      });
      const conversation = await support.requireVisible(customer, params.id);
      if (conversation.contactId !== customer.contact?.id) {
        throw new HelpdeskError(403, 'Only the author can rate this');
      }
      const data = z
        .object({
          rating: z.enum(['good', 'bad']).optional(),
          score: z.number().int().min(1).max(5).optional(),
          comment: z.string().trim().max(2000).optional(),
        })
        .refine(d =>
          config.ratingScale === 5 ? d.score !== undefined : d.rating
        )
        .parse(input);
      const updated = await support.rateAsCustomer(
        conversation,
        data.score ? (String(data.score) as '1') : (data.rating as 'good'),
        data.comment
      );
      if (!updated) {
        throw new HelpdeskError(409, 'Not open for a rating');
      }
      return json({ conversation: customerView(customer, updated) });
    }
  );

  const seenInput = z.object({ until: z.iso.datetime().optional() });

  define(
    'POST',
    'widget/conversations/:id/seen',
    async ({ request, params, body }) => {
      const { until } = seenInput.parse(await body().catch(() => ({})));
      const customer = await support.resolveCustomer(request, {
        create: false,
      });
      const conversation = await support.requireVisible(customer, params.id);
      const now = clock();
      // A reply that went out after they loaded the thread is not read, and is
      // yet to be mailed.
      const seenAt = until && new Date(until) < now ? new Date(until) : now;
      if (
        conversation.contactId === customer.contact?.id &&
        (!conversation.customerSeenAt || conversation.customerSeenAt < seenAt)
      ) {
        await store.updateConversation(conversation.id, {
          customerSeenAt: seenAt,
        });
      }
      return json({ ok: true });
    }
  );

  const uploadInput = z.object({
    filename: z.string().trim().min(1).max(200),
    contentType: z.string().regex(ATTACHMENT_TYPES),
    size: z.number().int().positive(),
  });

  async function startUpload(
    conversation: Conversation,
    raw: unknown,
    /** Off for an agent: the cap and an inbox's `uploads: false` bound what a customer can store. */
    customer = true
  ) {
    if (
      !config.storage ||
      (customer && !config.customerUploads(conversation.inbox))
    ) {
      throw new HelpdeskError(400, 'Uploads are disabled');
    }
    const data = uploadInput.parse(raw);
    if (data.size > config.maxAttachmentBytes) {
      throw new HelpdeskError(413, 'File too large');
    }
    if (
      customer &&
      (await store.countCustomerAttachments(conversation.id)) >= MAX_ATTACHMENTS
    ) {
      throw new HelpdeskError(429, 'Too many attachments');
    }
    const key = support.attachmentKey(conversation.id, data.filename);
    const attachment = await store.createAttachment({
      conversationId: conversation.id,
      messageId: null,
      key,
      filename: data.filename,
      contentType: data.contentType,
      size: data.size,
    });
    const upload = await config.storage.presignUpload(key, {
      contentType: data.contentType,
      maxBytes: config.maxAttachmentBytes,
    });
    return { id: attachment.id, upload };
  }

  async function completeUpload(conversation: Conversation, id: string) {
    const attachment = uuid.safeParse(id).success
      ? await store.getAttachment(id)
      : null;
    if (!attachment || attachment.conversationId !== conversation.id) {
      throw new HelpdeskError(404, 'Not found');
    }
    if (!(await config.storage?.exists(attachment.key))) {
      throw new HelpdeskError(409, 'Upload missing');
    }
    await store.updateAttachment(id, { uploaded: true });
    return { ok: true };
  }

  /**
   * A file for a reply or a note waits, unlisted, for the message it is sent
   * with: until then it is a row that is not `uploaded`, on no message.
   */
  async function stagedUploads(conversation: Conversation, ids: string[]) {
    const files: Attachment[] = [];
    for (const id of new Set(ids)) {
      const file = await store.getAttachment(id);
      if (!file || file.conversationId !== conversation.id || file.uploaded) {
        throw new HelpdeskError(400, 'Unknown attachment');
      }
      if (!(await config.storage?.exists(file.key))) {
        throw new HelpdeskError(409, 'Upload missing');
      }
      files.push(file);
    }
    return files;
  }

  async function download(
    conversation: Conversation,
    id: string,
    { notes = false } = {}
  ) {
    const attachment = uuid.safeParse(id).success
      ? await store.getAttachment(id)
      : null;
    if (
      !attachment?.uploaded ||
      attachment.conversationId !== conversation.id ||
      !config.storage
    ) {
      throw new HelpdeskError(404, 'Not found');
    }
    if (
      !notes &&
      attachment.messageId &&
      (await store.getMessage(attachment.messageId))?.internal
    ) {
      throw new HelpdeskError(404, 'Not found');
    }
    const location = await config.storage.presignDownload(
      attachment.key,
      attachment.filename,
      {
        contentType: attachment.contentType,
        inline: isInlineImage(attachment),
      }
    );
    return new Response(null, {
      status: 302,
      headers: { location, 'cache-control': 'no-store' },
    });
  }

  define(
    'POST',
    'widget/conversations/:id/attachments',
    async ({ request, params, body }) => {
      const input = await body();
      const customer = await support.resolveCustomer(request, {
        create: false,
      });
      const conversation = await support.requireVisible(customer, params.id);
      // Files live with the author's thread, so erasing a person erases theirs.
      if (conversation.contactId !== customer.contact?.id) {
        throw new HelpdeskError(403, 'Only the author can attach files');
      }
      await support.limitCustomer(request, customer);
      return json(await startUpload(conversation, input), 201);
    }
  );

  define(
    'POST',
    'widget/conversations/:id/attachments/:attachmentId/complete',
    async ({ request, params }) => {
      const customer = await support.resolveCustomer(request, {
        create: false,
      });
      const conversation = await support.requireVisible(customer, params.id);
      if (conversation.contactId !== customer.contact?.id) {
        throw new HelpdeskError(403, 'Only the author can attach files');
      }
      return json(await completeUpload(conversation, params.attachmentId));
    }
  );

  define(
    'GET',
    'widget/conversations/:id/attachments/:attachmentId',
    async ({ request, params }) => {
      const customer = await support.resolveCustomer(request, {
        create: false,
      });
      const conversation = await support.requireVisible(customer, params.id);
      return download(conversation, params.attachmentId);
    }
  );

  define('GET', 'widget/help', async ({ url }) => {
    const q = url.searchParams.get('q')?.trim().slice(0, 200);
    if (!q || !config.help) return json({ results: [] });
    const locale = support.toLocale(url.searchParams.get('locale'));
    return json({ results: (await config.help.search(q, locale)).slice(0, 5) });
  });

  define('GET', 'health', async () => {
    try {
      await support.ping();
      return json({ ok: true });
    } catch (error) {
      console.error('[helpdesk] health', error);
      return json({ ok: false }, 503);
    }
  });

  // Agent -------------------------------------------------------------------

  /**
   * Every agent route passes through here: a viewer may only read, a
   * supervisor-only route is refused once the team has a supervisor, and a
   * change that went through is written to the audit log with the fields it
   * sent, never their values.
   */
  const agentRoute = (
    method: string,
    path: string,
    run: (ctx: {
      request: Request;
      params: Params;
      url: URL;
      body: () => Promise<unknown>;
      agent: Agent;
    }) => Promise<Response>
  ) =>
    define(method, `agent/${path}`, async ctx => {
      const agent = await support.requireAgent(ctx.request);
      const action = `${method} ${path}`;
      if (method !== 'GET') {
        if (agent.role === 'viewer' && !VIEWER_WRITES.has(path)) {
          throw new HelpdeskError(403, 'Read-only');
        }
        if (
          SUPERVISOR_ONLY.has(action) &&
          agent.role !== 'supervisor' &&
          (await store.hasSupervisors())
        ) {
          throw new HelpdeskError(403, 'Supervisors only');
        }
      }
      let sent: unknown;
      const body = async () => {
        sent ??= await ctx.body();
        return sent;
      };
      const response = await run({ ...ctx, body, agent });
      if (method !== 'GET' && response.status < 400 && !UNAUDITED.has(action)) {
        const fields =
          sent && typeof sent === 'object' ? Object.keys(sent) : [];
        try {
          await store.recordAudit({
            agentId: agent.id,
            action,
            target: ctx.params.attachmentId || ctx.params.id || null,
            data: fields.length ? { fields } : {},
          });
        } catch (error) {
          console.error('[helpdesk] recording the audit log failed', error);
        }
      }
      return response;
    });
  /** A feature the config switched off has no routes, so the router answers 404 for them. */
  const featureRoute = (feature: Feature): typeof agentRoute =>
    config.features[feature] ? agentRoute : () => {};
  const dealsRoute = featureRoute('deals');
  const cannedRoute = featureRoute('canned');

  const tag = z.string().trim().min(1).max(50);
  const tags = z.array(tag).max(MAX_TAGS).optional();
  const { requireConversation } = support;

  // A contact's first captured context is only ever read for its source.
  const contactRow = ({
    firstContext,
    ...contact
  }: Awaited<ReturnType<typeof store.listContacts>>[number]) => ({
    ...contact,
    source: sourceOf(firstContext),
  });

  const contactName = ({ id, name, email }: Contact) => ({ id, name, email });
  const agentView = (c: Conversation) => ({
    ...c,
    subject: c.title ?? c.subject,
    customerSubject: c.subject,
    search: undefined,
    reference: support.reference(c),
    unread:
      c.waitingSince !== null &&
      (!c.agentSeenAt || c.agentSeenAt < c.lastMessageAt),
    customerTyping: Boolean(
      c.customerTypingUntil && c.customerTypingUntil > clock()
    ),
  });

  agentRoute('GET', 'settings', async () =>
    json({
      confirmation:
        (await store.getSetting<ConfirmationSetting>('confirmation')) ?? {},
      notice: await store.getSetting<NoticeSetting>('notice'),
      ai: await support.aiSettings(),
      recipients: (await store.getSetting<string[]>('recipients')) ?? [],
      closed: (await store.getSetting<ClosedDay[]>('closed')) ?? [],
    })
  );

  agentRoute('PUT', 'settings', async ({ body }) => {
    const data = z
      .object({
        confirmation: perLocale(1000).optional(),
        notice: z
          .object({
            enabled: z.boolean(),
            until: z.iso.datetime({ offset: true }).nullable(),
            inboxes: z.array(z.enum(Object.keys(config.inboxes))),
            title: perLocale(120),
            text: perLocale(1000),
          })
          .optional(),
        ai: z
          .object(
            Object.fromEntries(
              AI_FEATURES.map(f => [f, z.boolean().optional()])
            ) as Record<AiFeature, z.ZodOptional<z.ZodBoolean>>
          )
          .strict()
          .optional(),
        recipients: z.array(uuid).max(200).optional(),
        closed: z
          .array(
            z.object({
              date: calendarDate,
              name: z.string().trim().max(100).optional(),
            })
          )
          .max(366)
          .optional(),
      })
      .parse(await body());
    if (data.closed) {
      const byDate = new Map(data.closed.map(d => [d.date, d]));
      await support.setTeamClosed(
        [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
      );
    }
    if (data.recipients)
      await store.setSetting('recipients', [...new Set(data.recipients)]);
    if (data.confirmation)
      await store.setSetting('confirmation', data.confirmation);
    if (data.notice) {
      const inboxes = [...new Set(data.notice.inboxes)];
      await store.setSetting('notice', { ...data.notice, inboxes });
    }
    if (data.ai) {
      const stored = (await store.getSetting<Partial<AiSettings>>('ai')) ?? {};
      await store.setSetting('ai', { ...stored, ...data.ai });
    }
    return json({ ok: true });
  });

  featureRoute('overview')('GET', 'overview', async ({ url }) => {
    const days = z
      .enum(['7', '30', '90'])
      .catch('30')
      .parse(url.searchParams.get('days'));
    return json(await support.overview(Number(days)));
  });

  agentRoute('PATCH', 'me', async ({ agent, body }) => {
    const data = z
      .object({ awayUntil: z.iso.datetime({ offset: true }).nullable() })
      .parse(await body());
    await store.setAgentAway(
      agent.id,
      data.awayUntil ? new Date(data.awayUntil) : null
    );
    return json({ ok: true });
  });

  agentRoute('GET', 'audit', async ({ url, agent }) => {
    if (!(await support.canReadAudit(agent))) {
      throw new HelpdeskError(403, 'Supervisors only');
    }
    const p = url.searchParams;
    const id = (key: string) => uuid.optional().parse(p.get(key) || undefined);
    const before = z.iso
      .datetime({ offset: true })
      .optional()
      .parse(p.get('before') || undefined);
    const beforeId = id('beforeId');
    const limit = z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .catch(100)
      .parse(p.get('limit') ?? undefined);
    const entries = await store.listAudit({
      agentId: id('agentId'),
      target: p.get('target') || undefined,
      limit,
      before: before
        ? {
            createdAt: new Date(before),
            // Without an id, every entry at that time counts as seen.
            id: beforeId ?? '00000000-0000-0000-0000-000000000000',
          }
        : undefined,
    });
    return json({
      entries: entries.map(e => ({
        ...e,
        targetReference:
          e.targetReference === null
            ? null
            : formatReference(config.referencePrefix, e.targetReference),
      })),
    });
  });

  agentRoute('GET', 'me', async ({ agent }) =>
    json({
      agent,
      realtime: Boolean(config.realtime),
      referencePrefix: config.referencePrefix,
      referenceFormat: config.referenceFormat ?? null,
      types: config.types,
      statuses: STATUSES,
      priorities: config.priorities,
      defaultPriority: config.defaultPriority,
      priorityLabels: config.priorityLabels ?? {},
      tiers: config.tiers,
      channels: CHANNELS,
      sla: Boolean(config.sla),
      email: Boolean(config.email),
      minResponse: [
        config.sla?.default,
        ...Object.values(config.sla?.tiers ?? {}),
      ].some(policy => policy?.minResponseMinutes),
      ratingScale: config.ratingScale,
      inboxes: Object.keys(config.inboxes),
      /** Where someone added to a conversation is told so by email. */
      invitingInboxes: config.email
        ? Object.keys(config.inboxes).filter(
            key => config.inboxes[key]?.widgetUrl
          )
        : [],
      inboxHours: Object.fromEntries(
        Object.entries(config.inboxes).flatMap(([key, inbox]) =>
          inbox.hours ? [[key, config.hoursOf(key)]] : []
        )
      ),
      inboxNames: Object.fromEntries(
        Object.entries(config.inboxes).map(([key, inbox]) => [
          key,
          inbox.name ?? {},
        ])
      ),
      leadStages: config.leadStages,
      dealStages: config.dealStages,
      customFields: config.customFields ?? {},
      segments: Object.fromEntries(
        Object.values(config.inboxes).flatMap(inbox =>
          (inbox.qualify?.options ?? []).map(o => [
            o.value,
            { label: o.label, badge: o.badge ?? o.label },
          ])
        )
      ),
      ai: Boolean(config.ai),
      uploads: Boolean(config.storage),
      aiFeatures: await support.aiSettings(),
      auditLog: await support.canReadAudit(agent),
      features: config.features,
    })
  );

  agentRoute('GET', 'unread', async () =>
    json({ waiting: await store.countWaiting() })
  );

  agentRoute('GET', 'tags', async () => json({ tags: await store.topTags() }));

  agentRoute('GET', 'agents', async () =>
    json({ agents: await store.listAgents() })
  );

  agentRoute('DELETE', 'agents/:id', async ({ params }) => {
    const target = await requireRow(params.id, store.getAgent);
    await support.removeAgent(target.externalUserId);
    return json({ ok: true });
  });

  /** The agent inbox's query parameters as a filter, for its list and for saved views. */
  function inboxFilter(p: URLSearchParams, agentId: string) {
    const id = (key: string) => uuid.optional().parse(p.get(key) || undefined);
    const assignee = p.get('assignee');
    const status = p.get('status');
    const days = z
      .enum(['7', '30', '90'])
      .optional()
      .parse(p.get('days') || undefined);
    return {
      inbox: p.get('inbox') || undefined,
      status: status && status !== 'any' ? status : undefined,
      assigneeId:
        assignee === 'me'
          ? agentId
          : assignee === 'none'
            ? null
            : id('assignee'),
      contactId: id('contactId'),
      companyId: id('companyId'),
      tag: p.get('tag')?.trim().toLowerCase() || undefined,
      tier: p.get('tier') || undefined,
      channel: p.get('channel') || undefined,
      query: p.get('q') || undefined,
      priority: p.get('priority') === 'high' ? ('high' as const) : undefined,
      // The Statistics page's periods, so its figures open the list they count.
      since: days
        ? new Date(clock().getTime() - Number(days) * 86_400_000)
        : undefined,
      sort:
        p.get('sort') === 'priority'
          ? ('priority' as const)
          : p.get('sort') === 'sla'
            ? ('sla' as const)
            : ('waiting' as const),
    };
  }

  agentRoute('POST', 'conversations', async ({ body, agent }) => {
    const { conversation } = await support.openConversation(
      await body(),
      agent
    );
    return json({ conversation: agentView(conversation) }, 201);
  });

  agentRoute('GET', 'conversations', async ({ url, agent }) => {
    const filter = inboxFilter(url.searchParams, agent.id);
    // The assignee tabs split what the other filters leave, priority and period included.
    const read = () =>
      Promise.all([
        store.listInbox(filter),
        store.countInbox({ ...filter, assigneeId: undefined }),
        store.countInbox({ ...filter, assigneeId: agent.id }),
        store.countInbox({ ...filter, assigneeId: null }),
      ]);
    let [rows, all, mine, unassigned] = await read();
    if (await support.settleAll(rows.map(r => r.conversation))) {
      [rows, all, mine, unassigned] = await read();
    }
    const counts = { all, mine, unassigned };
    const ids = rows.map(r => r.conversation.id);
    const [last, waits, viewers] = await Promise.all([
      store.lastMessages(ids),
      support.lastWaits(rows.map(r => r.conversation)),
      store.viewers(ids, agent.id),
    ]);
    return json({
      counts,
      conversations: rows.map(r => ({
        ...agentView(r.conversation),
        /** When a reply written now would arrive; null for at once. */
        nextReplyAt: support.nextReplyAt(
          r.conversation,
          last.get(r.conversation.id),
          waits.get(r.conversation.id)
        ),
        preview: previewOf(last.get(r.conversation.id)?.body, 160),
        viewers: viewers.get(r.conversation.id) ?? [],
        contact: contactName(r.contact),
      })),
    });
  });

  type SavedView = { id: string; name: string; query: string };
  const viewsKey = (agentId: string | null) =>
    agentId ? `views:agent:${agentId}` : 'views:shared';
  const readViews = async (key: string) =>
    (await store.getSetting<SavedView[]>(key)) ?? [];
  // ponytail: read-modify-write on one setting row; two agents saving shared views in the same instant can drop one.
  async function findView(agent: Agent, id: string) {
    for (const key of [viewsKey(agent.id), viewsKey(null)]) {
      const views = await readViews(key);
      if (!views.some(v => v.id === id)) continue;
      requireOwnView(agent, key);
      return { key, views };
    }
    throw new HelpdeskError(404, 'Not found');
  }
  /** A viewer keeps views of their own; the team's are for those who can write. */
  function requireOwnView(agent: Agent, key: string) {
    if (agent.role === 'viewer' && key === viewsKey(null)) {
      throw new HelpdeskError(403, 'Read-only');
    }
  }

  agentRoute('GET', 'notifications', async ({ agent }) => {
    const [rows, seenAt] = await Promise.all([
      store.notificationsFor(agent.id),
      store.notificationsSeenAt(agent.id),
    ]);
    return json({
      // An open chat is a customer waiting, so it counts until someone takes it.
      unread: rows.filter(r => r.kind === 'chat' || !seenAt || r.at > seenAt)
        .length,
      notifications: rows.map(r => ({
        kind: r.kind,
        conversationId: r.conversation_id,
        reference: support.reference(r),
        subject: r.subject,
        who: r.who,
        at: r.at,
      })),
    });
  });

  agentRoute('POST', 'notifications/seen', async ({ agent }) => {
    await store.markNotificationsSeen(agent.id);
    return json({ ok: true });
  });

  agentRoute('GET', 'views', async ({ agent }) => {
    const [own, shared] = await Promise.all([
      readViews(viewsKey(agent.id)),
      readViews(viewsKey(null)),
    ]);
    const views = [
      ...own.map(v => ({ ...v, shared: false })),
      ...shared.map(v => ({ ...v, shared: true })),
    ];
    // A view stored before its filters were checked must not hide the others.
    const counts = await Promise.all(
      views.map(v => {
        try {
          return store.countInbox(
            inboxFilter(new URLSearchParams(v.query), agent.id)
          );
        } catch {
          return null;
        }
      })
    );
    // ponytail: one count per sidebar entry; group them in the store if a host runs dozens of inboxes.
    const open = (filter: { assigneeId?: string | null; inbox?: string }) =>
      store.countInbox({ status: 'open', ...filter });
    const inboxes = Object.keys(config.inboxes);
    const [all, mine, unassigned, high, snoozed, scheduled, ...perInbox] =
      await Promise.all([
        open({}),
        open({ assigneeId: agent.id }),
        open({ assigneeId: null }),
        store.countInbox({ status: 'open', priority: 'high' }),
        store.countInbox({ status: 'snoozed' }),
        store.countInbox({ status: 'scheduled' }),
        ...inboxes.map(inbox => open({ inbox })),
      ]);
    return json({
      views: views.map((v, i) => ({ ...v, count: counts[i] })),
      counts: {
        all,
        mine,
        unassigned,
        high,
        snoozed,
        scheduled,
        inboxes: Object.fromEntries(inboxes.map((k, i) => [k, perInbox[i]])),
      },
    });
  });

  agentRoute('POST', 'views', async ({ agent, body }) => {
    const data = z
      .object({
        name: z.string().trim().min(1).max(80),
        query: z.string().max(2000),
        shared: z.boolean().default(false),
      })
      .parse(await body());
    const given = new URLSearchParams(data.query);
    const query = new URLSearchParams(
      VIEW_FILTERS.flatMap(k => {
        const value = given.get(k)?.trim();
        return value ? [[k, value]] : [];
      })
    ).toString();
    // Refuses what the inbox could not filter by, such as an unknown assignee.
    inboxFilter(new URLSearchParams(query), agent.id);
    const key = viewsKey(data.shared ? null : agent.id);
    requireOwnView(agent, key);
    const views = await readViews(key);
    if (views.length >= MAX_VIEWS) {
      throw new HelpdeskError(409, 'Too many views');
    }
    const view = { id: randomUUID(), name: data.name, query };
    await store.setSetting(key, [...views, view]);
    return json({ view: { ...view, shared: data.shared } }, 201);
  });

  agentRoute('PATCH', 'views/:id', async ({ agent, params, body }) => {
    const { name } = z
      .object({ name: z.string().trim().min(1).max(80) })
      .parse(await body());
    const { key, views } = await findView(agent, params.id);
    await store.setSetting(
      key,
      views.map(v => (v.id === params.id ? { ...v, name } : v))
    );
    return json({ ok: true });
  });

  agentRoute('DELETE', 'views/:id', async ({ agent, params }) => {
    const { key, views } = await findView(agent, params.id);
    await store.setSetting(
      key,
      views.filter(v => v.id !== params.id)
    );
    return json({ ok: true });
  });

  /** The host's links for a contact and company; a failing hook or a non-web URL shows nothing rather than an error. */
  async function hostLinks(
    contact: Contact | null,
    company: Company | null,
    identities: { channel: string; externalId: string }[] = []
  ) {
    if (!config.links || (!contact && !company)) return [];
    try {
      const links = await config.links(
        contact && {
          id: contact.id,
          name: contact.name,
          email: contact.email,
          userId:
            identities.find(i => i.channel === 'host')?.externalId ?? null,
        },
        company && {
          id: company.id,
          name: company.name,
          domain: company.domain,
          orgId: company.externalOrgId,
        }
      );
      return links.filter(link => {
        try {
          return ['http:', 'https:'].includes(new URL(link.url).protocol);
        } catch {
          return false;
        }
      });
    } catch (error) {
      console.error('[helpdesk] links failed', error);
      return [];
    }
  }

  agentRoute('GET', 'conversations/:id', async ({ params, agent }) => {
    const conversation = await requireConversation(params.id);
    const [
      contact,
      company,
      people,
      messages,
      files,
      identities,
      events,
      viewers,
    ] = await Promise.all([
      store.getContact(conversation.contactId),
      conversation.companyId ? store.getCompany(conversation.companyId) : null,
      support.peopleOn(conversation),
      store.listMessages(conversation.id, { includeInternal: true }),
      store.listAttachments(conversation.id),
      store.listIdentities(conversation.contactId),
      store.listEvents(conversation.id),
      store.viewers([conversation.id], agent.id),
      // Written on the GET so opening a thread fires no HELPDESK_CHANGED refetch.
      store.markAgentSeen(conversation.id),
      store.markViewing(agent.id, conversation.id),
    ]);
    const domain = contact?.email?.split('@')[1];
    // A contact already filed under a company is offered that one; only an
    // unfiled one falls back to its email domain.
    const suggestedCompany = contact?.companyId
      ? await store.getCompany(contact.companyId)
      : domain
        ? await store.findCompanyByDomain(domain)
        : null;
    return json({
      conversation: {
        ...agentView(conversation),
        nextReplyAt: support.nextReplyAt(
          conversation,
          messages
            .filter(m => !m.message.internal && !m.message.automation)
            .at(-1)?.message,
          messages
            .filter(m => m.message.deliverAt && !m.message.timeChosen)
            .at(-1)?.message.deliverAt
        ),
        aiSuggestion: await support.allowedSuggestion(
          conversation.aiSuggestion
        ),
      },
      contact: contact && {
        ...contact,
        // A host's user is known by their account; that alone proves no address.
        verified: identities.some(i => i.verified && i.channel !== 'host'),
      },
      company,
      suggestedCompany,
      links: await hostLinks(contact, company, identities),
      customerContext: conversation.companyId
        ? await support.companyContext(conversation.companyId)
        : {},
      people,
      viewers: viewers.get(conversation.id) ?? [],
      messages: messages.map(m => ({
        ...m.message,
        search: undefined,
        agentName: m.agentName,
        contactName: m.contactName,
      })),
      attachments: files,
      events,
    });
  });

  agentRoute('PATCH', 'conversations/:id', async ({ params, body, agent }) => {
    const conversation = await requireConversation(params.id);
    const current = await support.changeConversation(
      conversation,
      await body(),
      agent.id
    );
    return json({ conversation: current && agentView(current) });
  });

  const bulkBody = support.changeInput
    .omit({ subject: true, companyId: true, tags: true })
    .extend({
      ids: z
        .array(uuid)
        .min(1)
        .max(100)
        .transform(list => [...new Set(list)]),
      addTag: tag.toLowerCase().optional(),
      /** One answer to every selected conversation, as its own reply. */
      reply: z.string().trim().min(1).max(20_000).optional(),
      note: z.string().trim().min(1).max(20_000).optional(),
    });

  agentRoute('POST', 'conversations/bulk', async ({ body, agent }) => {
    const { ids, addTag, reply, note, ...fields } = bulkBody.parse(
      await body()
    );
    const { status, snoozedUntil, ...now } = await support.checkChange(fields);
    // A reply goes first, as from the composer: when it is held, the status waits with it.
    const data = reply ? now : { ...now, status, snoozedUntil };
    await support.deliverDue(ids);
    // Read before the transaction: inside it a second pool connection could
    // wait on connections held by batches that wait on it.
    const lastMessages =
      status && status !== 'resolved' && !reply
        ? await store.lastMessages(ids)
        : new Map<string, Message>();
    const { missing, changes } = await store.updateConversations(
      ids,
      conversation => {
        if (conversation.mergedIntoId) return {};
        const tags =
          addTag && !conversation.tags.includes(addTag)
            ? [...conversation.tags, addTag]
            : undefined;
        if (tags && tags.length > MAX_TAGS) {
          throw new HelpdeskError(400, 'Too many tags', [conversation.id]);
        }
        return support.changePatch(
          conversation,
          tags ? { ...data, tags } : data,
          lastMessages.get(conversation.id),
          agent.id
        );
      }
    );
    if (missing.length > 0) {
      throw new HelpdeskError(404, 'Not found', missing);
    }
    for (const { before, updated, patch } of changes) {
      await emitUpdated(config, before, updated, patch, agent.id);
    }
    // One that fails is named, so a second try writes to nobody twice.
    const failed: string[] = [];
    const unchanged: string[] = [];
    const held: string[] = [];
    for (const { before, updated } of changes) {
      if (!note && !reply) break;
      if (!updated || updated.mergedIntoId) {
        failed.push(before.id);
        continue;
      }
      try {
        if (note) await support.addAgentMessage(agent.id, updated, note, true);
        if (reply) {
          const current = note
            ? await store.getConversation(updated.id)
            : updated;
          if (current) {
            const message = await support.addAgentMessage(
              agent.id,
              current,
              reply,
              false,
              [],
              { claim: fields.assigneeId === undefined }
            );
            if (message.deliverAt) held.push(updated.id);
          }
        }
      } catch (error) {
        console.error(`[helpdesk] writing to ${updated.id} failed`, error);
        failed.push(updated.id);
        continue;
      }
      if (!reply || !(status || snoozedUntil !== undefined)) continue;
      try {
        await support.changeConversation(
          updated,
          {
            status,
            snoozedUntil: snoozedUntil?.toISOString() ?? snoozedUntil,
          },
          agent.id
        );
      } catch (error) {
        // The reply is out, so naming it as failed would have it sent again.
        console.error(`[helpdesk] changing ${updated.id} failed`, error);
        unchanged.push(updated.id);
      }
    }
    return json({
      ok: failed.length + unchanged.length === 0,
      ...(failed.length > 0 && { failed }),
      ...(unchanged.length > 0 && { unchanged }),
      ...(held.length > 0 && { held }),
    });
  });

  agentRoute(
    'POST',
    'conversations/:id/messages',
    async ({ params, body, agent }) => {
      const conversation = await requireConversation(params.id);
      const data = z
        .object({
          body: z.string().trim().min(1).max(20_000),
          internal: z.boolean().default(false),
          notify: z.array(uuid).max(20).default([]),
          attachments: z.array(uuid).max(MAX_ATTACHMENTS).default([]),
          deliverAt: sendTime.optional(),
        })
        .refine(d => !(d.internal && d.deliverAt), {
          message: 'A note cannot be scheduled',
          path: ['deliverAt'],
        })
        .parse(await body());
      const message = await support.addAgentMessage(
        agent.id,
        conversation,
        data.body,
        data.internal,
        data.notify,
        {
          files: await stagedUploads(conversation, data.attachments),
          sendAt: data.deliverAt,
        }
      );
      return json({ id: message.id, deliverAt: message.deliverAt }, 201);
    }
  );

  // A reply that is held until its `deliverAt`.
  const heldRoute = (
    method: string,
    path: string,
    run: (
      conversation: Conversation,
      messageId: string,
      agentId: string,
      body: () => Promise<unknown>
    ) => Promise<unknown>
  ) =>
    agentRoute(
      method,
      `conversations/:id/messages/:messageId${path}`,
      async ({ params, agent, body }) => {
        const conversation = await requireConversation(params.id);
        if (!uuid.safeParse(params.messageId).success) {
          throw new HelpdeskError(404, 'Not found');
        }
        const now = await run(conversation, params.messageId, agent.id, body);
        return json({ ok: true, ...(now as object | undefined) });
      }
    );

  heldRoute('POST', '/send', support.sendHeld);
  heldRoute('DELETE', '', support.deleteHeld);
  heldRoute('PATCH', '', async (conversation, messageId, agentId, body) => {
    const data = z
      .object({
        body: z.string().trim().min(1).max(20_000).optional(),
        deliverAt: sendTime.optional(),
      })
      .refine(d => d.body !== undefined || d.deliverAt, 'Nothing to change')
      .parse(await body());
    return support.editHeld(conversation, messageId, agentId, {
      body: data.body,
      sendAt: data.deliverAt,
    });
  });

  agentRoute(
    'POST',
    'conversations/:id/attachments',
    async ({ params, body }) =>
      json(
        await startUpload(
          await requireConversation(params.id),
          await body(),
          false
        ),
        201
      )
  );

  agentRoute('POST', 'conversations/:id/typing', async ({ params }) => {
    await support.agentTyping(await requireConversation(params.id));
    return json({ ok: true });
  });

  agentRoute('GET', 'events', async ({ request }) => {
    if (!config.realtime) throw new HelpdeskError(404, 'Not found');
    return eventStream(config.realtime, {
      request,
      // An agent typing is the customer's to see.
      visible: change => change.kind !== 'typing' || change.by === 'customer',
    });
  });

  agentRoute(
    'POST',
    'conversations/:id/participants',
    async ({ params, body, agent }) => {
      const data = z
        .union([
          z.object({ contactId: uuid }),
          z.object({
            email: z.string().trim().pipe(z.email().max(MAX_ADDRESS)),
            name: z.string().trim().max(200).optional(),
          }),
        ])
        .parse(await body());
      await support.addPerson(
        await requireConversation(params.id),
        data,
        agent.id
      );
      return json({ ok: true });
    }
  );

  agentRoute(
    'DELETE',
    'conversations/:id/participants/:contactId',
    async ({ params, agent }) => {
      const conversation = await requireConversation(params.id);
      if (!uuid.safeParse(params.contactId).success) {
        throw new HelpdeskError(404, 'Not found');
      }
      await support.removePerson(conversation, params.contactId, agent.id);
      return json({ ok: true });
    }
  );

  agentRoute(
    'POST',
    'conversations/:id/merge',
    async ({ params, body, agent }) => {
      const source = await requireConversation(params.id);
      const address = z.string().max(MAX_ADDRESS).nullable();
      const { targetId, seen } = z
        .object({
          targetId: uuid,
          seen: z.object({ source: address, target: address }).optional(),
        })
        .parse(await body());
      if (targetId === source.id) {
        throw new HelpdeskError(400, 'A conversation cannot merge into itself');
      }
      const found = await store.getConversation(targetId);
      if (!found) throw new HelpdeskError(400, 'Unknown conversation');
      const target = await support.settle(found);
      const merged = await store.mergeConversation(
        source.id,
        target.id,
        agent.id,
        {
          source: support.reference(source),
          target: support.reference(target),
        },
        seen
      );
      if (merged !== true) {
        throw new HelpdeskError(
          409,
          {
            merged: 'Already merged',
            held: 'A reply is still scheduled',
            changed: 'A customer goes by another address now',
            removed: 'Someone removed from one can read the other',
            direction: 'Merge the other way round',
          }[merged],
          undefined,
          merged
        );
      }
      for (const { id } of [source, target]) {
        await publishChange(config.realtime, {
          conversationId: id,
          kind: 'conversation',
        });
      }
      return json({ ok: true });
    }
  );

  agentRoute('POST', 'conversations/:id/draft', async ({ params, body }) => {
    const conversation = await requireConversation(params.id);
    // Asking for a draft took no body before rewrites existed, so none still means a draft.
    const raw = await body().catch(error => {
      if (error instanceof SyntaxError) return {};
      throw error;
    });
    const data = z
      .object({
        mode: z.enum(['shorten', 'formal', 'translate']).optional(),
        text: z.string().trim().min(1).max(20_000).optional(),
      })
      .refine(d => !d.mode || d.text, { message: 'A mode needs the text' })
      .parse(raw ?? {});
    return json({
      text:
        data.mode && data.text
          ? await support.rewriteDraft(conversation, data.mode, data.text)
          : await support.draftReply(conversation),
    });
  });

  agentRoute('POST', 'conversations/:id/triage', async ({ params }) => {
    const conversation = await requireConversation(params.id);
    if (!config.ai) throw new HelpdeskError(400, 'AI is not configured');
    await support.triage(conversation);
    return json({ ok: true });
  });

  agentRoute(
    'POST',
    'conversations/:id/suggestion',
    async ({ params, body, agent }) => {
      const conversation = await requireConversation(params.id);
      const suggestion = await support.allowedSuggestion(
        conversation.aiSuggestion
      );
      if (!suggestion) throw new HelpdeskError(404, 'No suggestion');
      const data = z
        .object({ action: z.enum(['accept', 'dismiss']) })
        .parse(await body());
      if (data.action === 'accept' && suggestion.acceptedAt) {
        return json({ ok: true });
      }
      if (data.action === 'dismiss') {
        await store.updateConversation(conversation.id, { aiSuggestion: null });
      } else {
        const patch: Partial<Conversation> = {
          ...support.changePatch(
            conversation,
            {
              type: suggestion.type ?? conversation.type,
              priority: suggestion.priority ?? conversation.priority,
            },
            undefined,
            agent.id
          ),
          // An agent's own title stands; the banner never offered to replace it.
          title: conversation.title ?? suggestion.title,
          aiSuggestion: { ...suggestion, acceptedAt: clock().toISOString() },
        };
        const updated = await store.updateConversation(conversation.id, patch);
        await emitUpdated(config, conversation, updated, patch, agent.id);
      }
      await store.recordEvents([
        {
          conversationId: conversation.id,
          agentId: agent.id,
          kind:
            data.action === 'accept'
              ? 'suggestion.accepted'
              : 'suggestion.dismissed',
        },
      ]);
      return json({ ok: true });
    }
  );

  agentRoute(
    'GET',
    'conversations/:id/attachments/:attachmentId',
    async ({ params }) =>
      download(await requireConversation(params.id), params.attachmentId, {
        notes: true,
      })
  );

  cannedRoute('GET', 'canned', async () =>
    json({ replies: await store.listCannedReplies() })
  );

  const cannedReply = z.object({
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20_000),
    locale: z.enum(['en', 'de', 'fr', 'it']).nullable().optional(),
  });

  cannedRoute('POST', 'canned', async ({ body }) => {
    const data = cannedReply.parse(await body());
    return json({ reply: await store.createCannedReply(data) }, 201);
  });

  cannedRoute('PATCH', 'canned/:id', async ({ params, body }) => {
    if (!uuid.safeParse(params.id).success)
      throw new HelpdeskError(404, 'Not found');
    const data = cannedReply.parse(await body());
    const replaced = { ...data, locale: data.locale ?? null };
    if (!(await store.updateCannedReply(params.id, replaced)))
      throw new HelpdeskError(404, 'Not found');
    return json({ ok: true });
  });

  cannedRoute('DELETE', 'canned/:id', async ({ params }) => {
    if (!uuid.safeParse(params.id).success)
      throw new HelpdeskError(404, 'Not found');
    await store.deleteCannedReply(params.id);
    return json({ ok: true });
  });

  // CRM ---------------------------------------------------------------------

  // A value equal to the stored one passes, so a record whose field or stage
  // the host has since removed can still be saved with its other changes.
  const customValues = (
    entity: 'contact' | 'company' | 'deal',
    stored: Record<string, unknown>
  ) =>
    z
      .record(z.string(), z.union([z.string(), z.number(), z.null()]))
      .superRefine((values, ctx) => {
        const defs = config.customFields?.[entity] ?? [];
        for (const [key, value] of Object.entries(values)) {
          if (value === stored[key]) continue;
          const def = defs.find(d => d.key === key);
          if (!def) {
            ctx.addIssue({
              code: 'custom',
              path: [key],
              message: 'Unknown field',
            });
          } else if (value !== null && !customValueValid(def, value)) {
            ctx.addIssue({
              code: 'custom',
              path: [key],
              message: 'Invalid value',
            });
          }
        }
      });

  const requireRow = async <T>(
    id: string,
    get: (id: string) => Promise<T | null>
  ) => {
    if (!uuid.safeParse(id).success) throw new HelpdeskError(404, 'Not found');
    const row = await get(id);
    if (!row) throw new HelpdeskError(404, 'Not found');
    return row;
  };

  const leadStage = (stored?: string | null) =>
    z
      .string()
      .refine(s => config.leadStages.includes(s) || s === stored)
      .nullable()
      .optional();

  agentRoute('GET', 'contacts', async ({ url }) => {
    const p = url.searchParams;
    return json({
      contacts: (
        await store.listContacts({
          query: p.get('q') || undefined,
          leadStage: p.get('leadStage') || undefined,
          companyId: uuid.optional().parse(p.get('companyId') || undefined),
        })
      ).map(contactRow),
    });
  });

  agentRoute('POST', 'contacts', async ({ body }) => {
    const data = z
      .object({
        name: z.string().trim().min(1).max(200),
        email: z.email().max(MAX_ADDRESS).optional(),
        companyId: uuid.nullable().optional(),
        leadStage: leadStage(),
      })
      .parse(await body());
    if (data.companyId) await requireRow(data.companyId, store.getCompany);
    const contact = await store.createContact({
      ...data,
      email: data.email?.toLowerCase() ?? null,
    });
    return json({ contact }, 201);
  });

  agentRoute('GET', 'contacts/:id', async ({ params }) => {
    const contact = await requireRow(params.id, store.getContact);
    const [identities, company, conversations, activities, deals] =
      await Promise.all([
        store.listIdentities(contact.id),
        contact.companyId ? store.getCompany(contact.companyId) : null,
        store.listInbox({ contactId: contact.id }),
        store.listActivities({ contactId: contact.id }),
        config.features.deals ? store.listDeals({ contactId: contact.id }) : [],
      ]);
    const first = conversations
      .map(r => r.conversation)
      .reduce<Conversation | undefined>(
        (a, c) => (!a || c.createdAt < a.createdAt ? c : a),
        undefined
      );
    return json({
      contact: { ...contact, source: sourceOf(first?.context) },
      identities: identities.map(i => ({
        channel: i.channel,
        verified: i.verified,
        externalId: i.channel === 'visitor' ? null : i.externalId,
      })),
      company,
      links: await hostLinks(contact, company, identities),
      conversations: conversations.map(r => agentView(r.conversation)),
      timeline: await timeline(
        conversations.map(r => r.conversation),
        activities
      ),
      deals: deals.map(d => d.deal),
    });
  });

  agentRoute('PATCH', 'contacts/:id', async ({ params, body }) => {
    const contact = await requireRow(params.id, store.getContact);
    const data = z
      .object({
        name: z.string().trim().max(200).nullable().optional(),
        companyId: uuid.nullable().optional(),
        leadStage: leadStage(contact.leadStage),
        tags,
        custom: customValues('contact', contact.custom).optional(),
        blocked: z.boolean().optional(),
      })
      .parse(await body());
    if (data.companyId) await requireRow(data.companyId, store.getCompany);
    return json({ contact: await store.updateContact(contact.id, data) });
  });

  agentRoute('POST', 'contacts/:id/merge', async ({ params, body }) => {
    const target = await requireRow(params.id, store.getContact);
    const data = z.object({ sourceId: uuid }).parse(await body());
    await requireRow(data.sourceId, store.getContact);
    await store.mergeContacts(target.id, data.sourceId);
    return json({ ok: true });
  });

  agentRoute('DELETE', 'contacts/:id', async ({ params }) => {
    const contact = await requireRow(params.id, store.getContact);
    return json(await support.deleteContact(contact.id));
  });

  agentRoute('GET', 'companies', async ({ url }) =>
    json({
      companies: await store.listCompanies({
        query: url.searchParams.get('q') || undefined,
        leadStage: url.searchParams.get('leadStage') || undefined,
      }),
    })
  );

  agentRoute('POST', 'companies', async ({ body }) => {
    const data = z
      .object({
        name: z.string().trim().min(1).max(200),
        domain: z.string().trim().toLowerCase().max(200).nullable().optional(),
        leadStage: leadStage(),
      })
      .parse(await body());
    return json({ company: await store.createCompany(data) }, 201);
  });

  agentRoute('GET', 'companies/:id', async ({ params }) => {
    const company = await requireRow(params.id, store.getCompany);
    const [contactList, conversations, activities, deals] = await Promise.all([
      store.listContacts({ companyId: company.id }),
      store.listInbox({ companyId: company.id }),
      store.listActivities({ companyId: company.id }),
      config.features.deals ? store.listDeals({ companyId: company.id }) : [],
    ]);
    return json({
      company,
      context: await support.companyContext(company.id),
      links: await hostLinks(null, company),
      contacts: contactList.map(contactRow),
      conversations: conversations.map(r => ({
        ...agentView(r.conversation),
        contact: contactName(r.contact),
      })),
      timeline: await timeline(
        conversations.map(r => r.conversation),
        activities
      ),
      deals: deals.map(d => d.deal),
    });
  });

  agentRoute('PATCH', 'companies/:id', async ({ params, body }) => {
    const company = await requireRow(params.id, store.getCompany);
    const data = z
      .object({
        name: z.string().trim().min(1).max(200).optional(),
        domain: z.string().trim().toLowerCase().max(200).nullable().optional(),
        leadStage: leadStage(company.leadStage),
        tags,
        custom: customValues('company', company.custom).optional(),
      })
      .parse(await body());
    return json({ company: await store.updateCompany(company.id, data) });
  });

  const dealStage = (stored?: string) =>
    z.string().refine(s => config.dealStages.includes(s) || s === stored);

  dealsRoute('GET', 'deals', async () => {
    const rows = await store.listDeals({});
    return json({
      deals: rows.map(r => ({
        ...r.deal,
        companyName: r.companyName,
        contactName: r.contactName,
      })),
    });
  });

  dealsRoute('POST', 'deals', async ({ body, agent }) => {
    const data = z
      .object({
        title: z.string().trim().min(1).max(200),
        companyId: uuid.nullable().optional(),
        contactId: uuid.nullable().optional(),
        stage: dealStage().optional(),
        value: z.number().nonnegative().nullable().optional(),
        currency: z.string().length(3).optional(),
        expectedCloseAt: z.iso.datetime().nullable().optional(),
      })
      .parse(await body());
    if (data.companyId) await requireRow(data.companyId, store.getCompany);
    if (data.contactId) await requireRow(data.contactId, store.getContact);
    const deal = await store.createDeal({
      ...data,
      stage: data.stage ?? config.dealStages[0] ?? 'new',
      value: data.value == null ? null : String(data.value),
      expectedCloseAt: data.expectedCloseAt
        ? new Date(data.expectedCloseAt)
        : null,
      ownerId: agent.id,
    });
    return json({ deal }, 201);
  });

  dealsRoute('PATCH', 'deals/:id', async ({ params, body }) => {
    const deal = await requireRow(params.id, store.getDeal);
    const data = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        stage: dealStage(deal.stage).optional(),
        value: z.number().nonnegative().nullable().optional(),
        currency: z.string().length(3).optional(),
        expectedCloseAt: z.iso.datetime().nullable().optional(),
        ownerId: uuid.nullable().optional(),
        custom: customValues('deal', deal.custom).optional(),
      })
      .parse(await body());
    if (data.ownerId && !(await store.getActiveAgent(data.ownerId))) {
      throw new HelpdeskError(400, 'Unknown agent');
    }
    const updated = await store.updateDeal(deal.id, {
      ...data,
      value:
        data.value === undefined
          ? undefined
          : data.value === null
            ? null
            : String(data.value),
      expectedCloseAt:
        data.expectedCloseAt === undefined
          ? undefined
          : data.expectedCloseAt
            ? new Date(data.expectedCloseAt)
            : null,
      ...(data.stage && data.stage !== deal.stage
        ? { stageChangedAt: clock() }
        : {}),
    });
    return json({ deal: updated });
  });

  dealsRoute('DELETE', 'deals/:id', async ({ params }) => {
    const deal = await requireRow(params.id, store.getDeal);
    await store.deleteDeal(deal.id);
    return json({ ok: true });
  });

  agentRoute('POST', 'activities', async ({ body, agent }) => {
    const data = z
      .object({
        kind: z.enum(['note', 'call', 'meeting']),
        body: z.string().trim().min(1).max(20_000),
        contactId: uuid.optional(),
        companyId: uuid.optional(),
        dealId: uuid.optional(),
        occurredAt: z.iso.datetime().optional(),
      })
      .refine(d => d.contactId || d.companyId || d.dealId)
      .parse(await body());
    if (data.contactId) await requireRow(data.contactId, store.getContact);
    if (data.companyId) await requireRow(data.companyId, store.getCompany);
    if (data.dealId) await requireRow(data.dealId, store.getDeal);
    const activity = await store.createActivity({
      ...data,
      agentId: agent.id,
      occurredAt: data.occurredAt ? new Date(data.occurredAt) : clock(),
    });
    return json({ activity }, 201);
  });

  async function timeline(
    list: Conversation[],
    activities: Awaited<ReturnType<typeof store.listActivities>>
  ) {
    return [
      ...list.map(c => ({
        kind: 'conversation' as const,
        at: c.createdAt,
        id: c.id,
        title: `${support.reference(c)} ${c.title ?? c.subject ?? ''}`.trim(),
      })),
      ...activities.map(a => ({
        kind: a.activity.kind,
        at: a.activity.occurredAt,
        id: a.activity.id,
        title: a.activity.event ?? a.activity.body ?? '',
        agentName: a.agentName,
        props: a.activity.props,
      })),
    ].sort((a, b) => +new Date(b.at) - +new Date(a.at));
  }

  // Inbound email -----------------------------------------------------------

  // Rating from an email: the link opens a page whose button records it, as a
  // mail scanner that follows every link must not cast a rating.
  async function ratePage(url: URL, submit: boolean) {
    const link = await support.verifyRatingLink(url.searchParams);
    const found =
      link && uuid.safeParse(link.conversationId).success
        ? await store.getConversation(link.conversationId)
        : null;
    const conversation = found && (await support.settle(found));
    if (
      !link ||
      !conversation ||
      // The link was theirs, and they have no part in it any more.
      (await support.isRemoved(conversation, conversation.contactId))
    ) {
      return page('en', 404, translator('en')('rate.invalid'));
    }
    const contact = await store.getContact(conversation.contactId);
    const locale = support.toLocale(contact?.locale);
    const t = translator(locale);
    const reference = support.reference(conversation);
    if (conversation.rating) {
      return page(locale, 200, t('rate.done', { reference }));
    }
    if (conversation.status !== 'resolved' || conversation.mergedIntoId) {
      return page(locale, 409, t('rate.closed', { reference }));
    }
    // A score from 1 to 5 reads its own lines; good and bad keep theirs.
    const key = /^\d$/.test(link.rating) ? 'score' : link.rating;
    const values = { reference, score: link.rating };
    if (!submit) {
      return page(
        locale,
        200,
        t(`rate.confirm.${key}`, values),
        t(`rate.button.${key}`, values)
      );
    }
    const updated = await support.rateAsCustomer(conversation, link.rating);
    return updated
      ? page(locale, 200, t(`rate.thanks.${key}`, values))
      : page(locale, 409, t('rate.closed', { reference }));
  }

  define('GET', 'rate', async ({ url }) => ratePage(url, false));
  define('POST', 'rate', async ({ url }) => ratePage(url, true));

  define('POST', 'inbound', async ({ request }) => {
    const secret = config.inboundWebhookSecret;
    const given = request.headers.get('authorization')?.replace(/^Bearer /, '');
    if (!secret || !given || !secretMatches(given, secret)) {
      throw new HelpdeskError(401, 'Unauthenticated');
    }
    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > MAX_INBOUND_BYTES) throw new HelpdeskError(413, 'Too large');
    const raw = Buffer.from(await request.arrayBuffer());
    if (raw.byteLength === 0) throw new HelpdeskError(400, 'Empty message');
    if (raw.byteLength > MAX_INBOUND_BYTES) {
      throw new HelpdeskError(413, 'Too large');
    }
    // Header parsers downstream are not linear in a crafted header; real mail
    // headers stay far below this.
    const head = raw
      .subarray(0, MAX_INBOUND_HEADER_BYTES + 4)
      .toString('latin1');
    if (!/\r?\n\r?\n/.test(head)) {
      throw new HelpdeskError(413, 'Headers too large');
    }
    await support.handleInbound(
      await toInbound(raw, (raw, from) =>
        fromDomainSigned(raw, from, config.dnsResolver)
      )
    );
    return json({ ok: true }, 202);
  });

  // Jobs --------------------------------------------------------------------

  define('POST', 'jobs', async ({ request }) => {
    const secret = config.jobsSecret;
    const given = request.headers.get('authorization')?.replace(/^Bearer /, '');
    if (!secret || !given || !secretMatches(given, secret)) {
      throw new HelpdeskError(401, 'Unauthenticated');
    }
    return json(await support.runJobs());
  });

  function corsHeaders(request: Request, path: string): HeadersInit {
    const origin = request.headers.get('origin');
    if (!origin || origin === ownOrigin || !path.startsWith('widget/')) {
      return {};
    }
    if (!allowedOrigins.has(origin)) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS',
      'access-control-allow-headers':
        'content-type, x-helpdesk-visitor, x-helpdesk-identity',
      'access-control-max-age': '600',
      vary: 'Origin',
    };
  }

  /**
   * Mutations must be JSON and, when a browser says where they come from, come
   * from this app or an inbox's allowed origin. The JSON requirement forces a
   * CORS preflight, so a cross-site form cannot ride an agent's cookie.
   */
  function checkMutation(request: Request, path: string) {
    // `rate` acts only on the signed link in its own URL, never on a session.
    if (
      request.method === 'GET' ||
      path === 'jobs' ||
      path === 'inbound' ||
      path === 'rate'
    ) {
      return;
    }
    // Only a POST can come from a plain form; PATCH and DELETE always preflight.
    const type = request.headers.get('content-type') ?? '';
    if (request.method === 'POST' && !type.startsWith('application/json')) {
      throw new HelpdeskError(415, 'Expected application/json');
    }
    const origin = request.headers.get('origin');
    if (!origin || origin === ownOrigin) return;
    if (path.startsWith('widget/') && allowedOrigins.has(origin)) return;
    throw new HelpdeskError(403, 'Cross-origin request refused');
  }

  return async function handler(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.startsWith(`${config.basePath}/`)
      ? url.pathname.slice(config.basePath.length + 1).replace(/\/$/, '')
      : '';
    const cors = corsHeaders(request, path);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    await support.refreshTeamClosed();

    for (const route of routes) {
      if (route.method !== request.method) continue;
      const match = route.pattern.exec(path);
      if (!match) continue;
      // Params are ids, never encoded; decoding one would only let `%E0` throw.
      const values = Object.fromEntries(
        route.keys.map((key, i) => [key, match[i + 1] ?? ''])
      );
      const params: Params = {
        id: values.id ?? '',
        attachmentId: values.attachmentId ?? '',
        messageId: values.messageId ?? '',
        contactId: values.contactId ?? '',
      };
      // Read once: the route and the audit log both look at it.
      let parsed: Promise<unknown> | undefined;
      try {
        checkMutation(request, path);
        const response = await route.run({
          request,
          params,
          url,
          body: () => (parsed ??= readJson(request)),
        });
        for (const [key, value] of Object.entries(cors)) {
          response.headers.set(key, value);
        }
        return response;
      } catch (error) {
        return errorResponse(error, cors);
      }
    }
    return json({ error: 'Not found' }, 404, cors);
  };
}

/** The JSON body, refused past `MAX_JSON_BYTES` before more of it is read. */
async function readJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_JSON_BYTES) {
    throw new HelpdeskError(413, 'Too large');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON_BYTES) {
      await reader.cancel();
      throw new HelpdeskError(413, 'Too large');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

type RouteDefiner = (method: string, path: string, run: Route['run']) => void;

function errorResponse(error: unknown, headers: HeadersInit) {
  if (error instanceof HelpdeskError) {
    return json(
      {
        error: error.message,
        ...(error.ids && { ids: error.ids }),
        ...(error.code && { code: error.code }),
      },
      error.status,
      headers
    );
  }
  if (error instanceof z.ZodError) {
    return json(
      {
        error: 'Invalid request',
        issues: error.issues.map(i => i.path.join('.')),
      },
      400,
      headers
    );
  }
  if (error instanceof SyntaxError) {
    return json({ error: 'Invalid JSON' }, 400, headers);
  }
  console.error('[helpdesk]', error);
  return json({ error: 'Internal error' }, 500, headers);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

function secretMatches(given: string, expected: string) {
  return timingSafeEqual(sha256(given), sha256(expected));
}

function customValueValid(
  def: NonNullable<
    NonNullable<Helpdesk['config']['customFields']>['contact']
  >[number],
  value: string | number
) {
  switch (def.type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'date':
      return typeof value === 'string' && !Number.isNaN(Date.parse(value));
    case 'select':
      return typeof value === 'string' && (def.options ?? []).includes(value);
    default:
      return typeof value === 'string' && value.length <= 2000;
  }
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .map(part => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}
