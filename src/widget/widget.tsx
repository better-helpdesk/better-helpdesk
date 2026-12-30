import {
  type ComponentProps,
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type { Locale, Translated } from '../config';
import { isInlineImage } from '../domain';
import {
  type Api,
  ApiError,
  createApi,
  uploadToStorage,
  useEvents,
  useResource,
} from '../ui/api';
import { CodeBlock } from '../ui/code-block';
import {
  ATTACHABLE,
  filesByMessage,
  isAttachable,
  MAX_FILES,
  pastedFiles,
  useFileDrop,
  useStagedFiles,
} from '../ui/files';
import {
  dateLocale,
  duration,
  nextWorkday,
  relativeTime,
  type Translate,
  translated,
  translator,
} from '../ui/i18n';
import { findPattern, plainText, RichText, unlabelLinks } from '../ui/rich';
import { RichEditor, type RichEditorHandle } from '../ui/rich-editor';
import {
  EMOJI_COLUMNS,
  EMOJI_GROUPS,
  emojiName,
  frequentEmoji,
  rememberEmoji,
  searchEmoji,
} from './emoji';
import { type Prompt, type Reported, usePrompt } from './prompt';
import { captureScreen, Redactor } from './redact';

export type WidgetEvent =
  | { name: 'helpdesk:open' }
  | {
      name: 'helpdesk:message-sent';
      detail: {
        inbox: string;
        type: string;
        segment?: string;
        reference: string;
      };
    }
  | { name: 'helpdesk:booking-clicked'; detail: { reference: string } };

/** What a host passes to `open()`: the form, and text to start it with. */
export type OpenRequest = { type?: string; subject?: string; message?: string };

type Prefill = { subject?: string; message?: string };

export type WidgetProps = {
  api: string;
  inbox: string;
  locale: Locale;
  /** Types offered; defaults to what the server allows. */
  types?: string[];
  /** Host context attached to new reports, e.g. `{ control: 'A.5.1' }`. */
  hostContext?: Record<string, string>;
  orgId?: string;
  /** Signed by the host for its signed-in user; see `identityTokenSecret`. */
  identityToken?: string;
  appVersion?: string;
  /** Text beside the launcher icon, e.g. "Questions? Write to us". */
  label?: string;
  /** In the page itself: always open, no launcher, the conversations first. */
  inline?: boolean;
  /** Set anew by the host to open the panel, on the form of `type` when the inbox offers it. */
  openRequest?: OpenRequest;
  /** What the page told the element happened on it. */
  reported?: Reported;
  errors: () => string[];
  onEvent?: (event: WidgetEvent) => void;
};

type Summary = {
  id: string;
  reference: string;
  subject: string | null;
  type: string;
  kind?: 'chat' | 'ticket';
  status: string;
  own: boolean;
  /** The host stores attachments and this inbox takes them, so the author can add files to a reply. */
  uploads?: boolean;
  unread: boolean;
  sharedWithCompany: boolean;
  lastMessageAt: string;
  preview: string | null;
  /** Closed to them since a merge, until they prove the address they typed. */
  locked?: boolean;
  /** Where it goes on since a merge, when they may read it there. */
  mergedInto?: string | null;
  rating?: 'good' | 'bad' | null;
  ratingScore?: number | null;
  merged?: boolean;
  agentSeenAt?: string | null;
  /** When the team aims to answer by, while nobody has. */
  respondBy?: string | null;
  /** An agent is writing a reply right now. */
  typing?: boolean;
};

type Notice = { lang: Locale; title: string; text: string };

type Session = {
  identified: boolean;
  name: string | null;
  email: string | null;
  /** Set where a visitor confirms their address with a code; `pending` once one was sent. */
  verify?: { confirmed: boolean; pending: boolean } | null;
  orgs: { id: string; name: string }[];
  types: string[];
  help: boolean;
  uploads: boolean;
  /** The server pushes changes over `widget/events`. */
  realtime?: boolean;
  /** A captcha this caller solves before a first message. */
  captcha?: { script: string; global: string; siteKey: string } | null;
  team: { name: string; initials: string; avatarUrl: string | null }[];
  teamName?: string | null;
  awayUntil?: string | null;
  /** Set while an inbox with hours is closed or its team away. */
  nextOpening?: string | null;
  agent?: { waiting: number; url: string } | null;
  confirmation?: string | null;
  /** What the team wants known before anyone writes. */
  notice?: Notice | null;
  /** Automated messages this person may see on a page. */
  prompts?: Prompt[];
  /** What the host calls each priority, such as P1. */
  priorityLabels?: Partial<Record<string, Translated>>;
  ratingScale?: 2 | 5;
  inbox: {
    title: Partial<Record<Locale, string>> | null;
    replyPromise: Partial<Record<Locale, string>> | null;
    privacyUrl: string | null;
    bookingUrl: string | null;
    qualify: {
      label: Translated;
      options: { value: string; label: Translated }[];
    } | null;
    /** Priorities the customer picks between on a ticket, each with what it means. */
    priorities?: { value: string; description: Translated }[] | null;
  } | null;
  conversations: Summary[];
};

type View =
  | { name: 'home' }
  | { name: 'types' }
  | {
      name: 'form';
      type: string;
      prefill?: Prefill;
      choices?: string[];
      prompt?: Prompt;
    }
  // `prompt` is the automated message being answered.
  | { name: 'chat'; prefill?: Prefill; prompt?: Prompt }
  | { name: 'list' }
  | { name: 'help'; query: string }
  // `query` is set while the conversation is being searched.
  | { name: 'thread'; id: string; query?: string };

// Keyed by API so two helpdesks on one origin keep separate visitors. The bare
// key is what earlier versions wrote, read once so nobody loses a conversation.
const VISITOR_KEY = 'helpdesk-visitor';
const visitorKey = (api: string) => `${VISITOR_KEY}:${api.replace(/\/$/, '')}`;
const SEARCHES_KEY = 'helpdesk-searches';
const LANDING_KEY = 'helpdesk-landing';
const REFERRER_KEY = 'helpdesk-referrer';

// Who a token names, read without verifying it: the server verifies every
// token. A refresh for the same person must not reload or remount anything.
function tokenSubject(token: string | undefined) {
  if (!token) return '';
  try {
    const body = token.split('.')[1] ?? '';
    const claims = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof claims.sub === 'string' ? claims.sub : token;
  } catch {
    return token;
  }
}

const NOTHING_REPORTED: Reported = new Map();
const NO_PROMPTS: Prompt[] = [];

function storage(kind: 'local' | 'session') {
  try {
    return kind === 'local' ? localStorage : sessionStorage;
  } catch {
    return null;
  }
}

/** A reload or in-site navigation is not where the visit came from. */
/**
 * A page's address without what the customer never sees on the review panel:
 * a query or fragment can carry a sign-in or reset token, so only the
 * campaign parameters stay.
 */
export function pageAddress(href: string) {
  try {
    const url = new URL(href);
    const utm = [...url.searchParams].filter(([k]) => k.startsWith('utm_'));
    const query = new URLSearchParams(utm).toString();
    return `${url.origin}${url.pathname}${query ? `?${query}` : ''}`;
  } catch {
    return '';
  }
}

const LINK_PARAM = 'helpdesk';

/** This page with a conversation open on it; the page's own query stays out, as above. */
const linkTo = (id: string) =>
  `${location.origin}${location.pathname}?${LINK_PARAM}=${id}`;

/** The conversation the page was opened with a link to. */
function linkedConversation() {
  const id = new URLSearchParams(location.search).get(LINK_PARAM) ?? '';
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

const INVITE_PARAM = 'helpdesk-invite';

/** What the link in an invitation mail carries besides the conversation. */
const linkedInvitation = () =>
  new URLSearchParams(location.search).get(INVITE_PARAM)?.slice(0, 200) || null;

/** Takes the invitation to `id` out of the address, and leaves the rest of it to the page. */
function dropInvitation(id: string) {
  if (linkedConversation() !== id || !linkedInvitation()) return;
  const query = location.search
    .slice(1)
    .split('&')
    .filter(part => !part.startsWith(`${INVITE_PARAM}=`))
    .join('&');
  // The page's router keeps its own state here.
  history.replaceState(
    history.state,
    '',
    `${location.origin}${location.pathname}?${query}${location.hash}`
  );
}

function externalReferrer() {
  try {
    const ref = document.referrer;
    return ref && new URL(ref).origin !== location.origin
      ? pageAddress(ref)
      : '';
  } catch {
    return '';
  }
}

/** The first page of this visit and its campaign parameters, for lead attribution. */
function attribution() {
  const store = storage('session');
  let landing = store?.getItem(LANDING_KEY) ?? null;
  if (!landing) {
    landing = location.href;
    store?.setItem(LANDING_KEY, pageAddress(landing));
    store?.setItem(REFERRER_KEY, externalReferrer());
  }
  // A visit that began before addresses were trimmed has the full one stored.
  landing = pageAddress(landing);
  const stored = store ? store.getItem(REFERRER_KEY) : externalReferrer();
  const referrer = stored ? pageAddress(stored) : '';
  const utm = Object.fromEntries(
    [...new URL(landing || location.origin).searchParams].filter(([k]) =>
      k.startsWith('utm_')
    )
  );
  return {
    ...(landing ? { landingPage: landing } : {}),
    ...(referrer ? { referrer } : {}),
    ...(Object.keys(utm).length ? { utm } : {}),
  };
}

const Icon = {
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  close: 'M18 6 6 18M6 6l12 12',
  check: 'M20 6 9 17l-5-5',
  back: 'M15 18l-6-6 6-6',
  next: 'M9 18l6-6-6-6',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  up: 'M18 15l-6-6-6 6',
  down: 'M6 9l6 6 6-6',
  expand: 'M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7',
  shrink: 'M20 10h-6V4M21 3l-7 7M4 14h6v6M3 21l7-7',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  send: 'M12 19V5M5 12l7-7 7 7',
  smile:
    'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01',
  camera:
    'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  clip: 'M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5',
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  messages:
    'M17 8h2a2 2 0 0 1 2 2v10l-4-4h-6a2 2 0 0 1-2-2v-1M15 4H5a2 2 0 0 0-2 2v10l4-4h8a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  ticket:
    'M3 8V6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v2a2 2 0 0 0 0 4v2a2 2 0 0 0 0 4v0a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2a2 2 0 0 0 0-4V8zM9 5v14',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  external:
    'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
};

const HELP_MARK = 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01';
/** Filled, the outline's two bubbles would merge, so the active tab parts them. */
const MESSAGES_SOLID =
  'M14 4H5a2 2 0 0 0-2 2v9.5L7.5 11H14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM19.5 8.1A2 2 0 0 1 21 10v10l-4-4h-6a2 2 0 0 1-1.7-1H15a4.5 4.5 0 0 0 4.5-4.5z';

/** What this browser searched the docs for last, newest first; per API, like the visitor. */
function recentSearches(api: string): string[] {
  try {
    const stored = JSON.parse(
      storage('local')?.getItem(`${SEARCHES_KEY}:${api}`) ?? '[]'
    );
    return Array.isArray(stored)
      ? stored.filter((q): q is string => typeof q === 'string')
      : [];
  } catch {
    return [];
  }
}

function rememberSearch(api: string, query: string) {
  const q = query.trim();
  if (q.length < 2) return;
  const next = [
    q,
    ...recentSearches(api).filter(s => s.toLowerCase() !== q.toLowerCase()),
  ].slice(0, 5);
  try {
    storage('local')?.setItem(`${SEARCHES_KEY}:${api}`, JSON.stringify(next));
  } catch {
    // Not remembered; the search worked all the same.
  }
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(
    () => typeof matchMedia === 'function' && matchMedia(query).matches
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const list = matchMedia(query);
    const onChange = () => setMatches(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Closes a pop-up on a press elsewhere, on Escape, and once focus has moved on. */
function useDismiss(open: boolean, setOpen: (open: boolean) => void) {
  const inside = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      // Outside the shadow root the event's target is the widget itself.
      if (inside.current && !event.composedPath().includes(inside.current))
        setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, setOpen]);
  return {
    trigger,
    inside: {
      ref: inside,
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key !== 'Escape' || !open) return;
        e.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      },
      onBlur: (e: React.FocusEvent) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          setOpen(false);
      },
    },
  };
}

/** Keeps Tab inside the full-screen sheet on phones. */
function trapFocus(event: React.KeyboardEvent<HTMLElement>) {
  const focusable = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'
    ),
  ].filter(el => !el.hasAttribute('disabled'));
  const first = focusable[0];
  const last = focusable.at(-1);
  const active = (event.currentTarget.getRootNode() as ShadowRoot)
    .activeElement;
  if (event.shiftKey && (active === first || active === event.currentTarget)) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first?.focus();
  }
}

function timeAgo(
  date: string,
  locale: Locale,
  t: Translate,
  format = relativeTime
) {
  return Date.now() - new Date(date).getTime() < 60_000
    ? t('time.justNow')
    : format(date, locale);
}

/** A chat's subject is its first words, so its preview can say them twice. */
function previewOf(c: Summary) {
  const repeats =
    c.kind === 'chat' &&
    c.subject &&
    c.preview?.startsWith(c.subject.replace(/…$/, ''));
  return repeats ? null : c.preview;
}

function Svg({ d, mark }: { d: string; mark?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true">
      <path d={d} />
      {mark && <path className="mark" fill="none" d={mark} />}
    </svg>
  );
}

function awayPromise(
  t: Translate,
  locale: Locale,
  until: Date,
  who: string | undefined
) {
  const day = (d: Date) =>
    new Intl.DateTimeFormat(dateLocale(locale), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(d);
  const values = { date: day(until), nextDay: day(nextWorkday(until)) };
  return who
    ? t('widget.awayNamed', { ...values, name: who })
    : t('widget.away', values);
}

function openingPromise(
  t: Translate,
  locale: Locale,
  opens: Date,
  who: string | undefined
) {
  const tag = dateLocale(locale);
  const soon = opens.getTime() - Date.now() < 6 * 86_400_000;
  const values = {
    day: new Intl.DateTimeFormat(tag, {
      weekday: 'long',
      ...(soon ? {} : { day: 'numeric', month: 'long' }),
    }).format(opens),
    time: new Intl.DateTimeFormat(tag, {
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(opens),
  };
  return who
    ? t('widget.closedNamed', { ...values, name: who })
    : t('widget.closed', values);
}

export function Widget(props: WidgetProps) {
  const { locale, inbox, onEvent } = props;
  const t = useMemo(() => translator(locale), [locale]);
  const token = useRef<string | null>(null);
  const identityToken = useRef(props.identityToken);
  const subject = tokenSubject(props.identityToken);
  identityToken.current = props.identityToken;
  const api = useMemo(
    () =>
      createApi(props.api, (): Record<string, string> => {
        // Read each time: another tab or widget may have written in since.
        const visitor =
          storage('local')?.getItem(visitorKey(props.api)) ??
          storage('local')?.getItem(VISITOR_KEY) ??
          token.current;
        return {
          ...(visitor ? { 'x-helpdesk-visitor': visitor } : {}),
          ...(identityToken.current
            ? { 'x-helpdesk-identity': identityToken.current }
            : {}),
        };
      }),
    [props.api]
  );
  const inline = Boolean(props.inline);
  const [linked] = useState(linkedConversation);
  const [invitation] = useState(linkedInvitation);
  const [open, setOpen] = useState(inline || linked !== null);
  const [view, setView] = useState<View>(
    linked ? { name: 'thread', id: linked } : { name: 'home' }
  );
  // The list holds the latest conversations only, and a link may be to an older one.
  const [loaded, setLoaded] = useState<Summary | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // Closed, it only needs to notice a reply to a thread the team still holds,
  // or, for an agent, a customer who wrote in.
  const [awaitingTeam, setAwaitingTeam] = useState(false);
  const [isAgent, setIsAgent] = useState(false);
  const orgId = props.orgId;
  const session = useResource(
    () =>
      api<Session>(
        `widget/session?inbox=${encodeURIComponent(inbox)}&locale=${locale}${
          orgId ? `&org=${encodeURIComponent(orgId)}` : ''
        }`
      ),
    `session:${inbox}:${locale}:${subject}:${orgId ?? ''}`,
    open || isAgent ? 60_000 : awaitingTeam ? 300_000 : undefined
  );
  useEffect(() => {
    setAwaitingTeam(
      Boolean(
        session.data?.conversations.some(c => c.status === 'open' && !c.locked)
      )
    );
    setIsAgent(Boolean(session.data?.agent));
  }, [session.data]);
  // The open thread hears its own changes through this, the list through the session.
  const changes = useMemo(() => new EventTarget(), []);
  useEvents(
    api,
    'widget/events',
    Boolean(session.data?.realtime) && (open || awaitingTeam || isAgent),
    change => {
      // Typing shows only in the open thread, not in the list the session carries.
      if (change.kind !== 'typing') void session.refresh();
      changes.dispatchEvent(new CustomEvent('change', { detail: change }));
    },
    // A confirmed address can make this browser part of another contact.
    `${session.data?.email ?? ''}:${session.data?.verify?.confirmed ?? ''}`
  );
  // A support page opens on the customer's conversations once there are any,
  // before Home's recent list can paint and take a click the switch would undo.
  const listed = useRef(false);
  useLayoutEffect(() => {
    if (!inline || listed.current || !session.data) return;
    listed.current = true;
    if (session.data.conversations.length > 0)
      setView(v => (v.name === 'thread' ? v : { name: 'list' }));
  }, [inline, session.data]);
  // Another person's thread is not theirs to read, so a sign-in, sign-out or
  // switch of user leaves it for the list. A linked one stays, to load again as
  // whoever a late sign-in turns out to be.
  const shownSubject = useRef(subject);
  useEffect(() => {
    if (shownSubject.current === subject) return;
    shownSubject.current = subject;
    setView(v =>
      v.name === 'thread' && v.id !== linked ? { name: 'list' } : v
    );
  }, [subject, linked]);
  // What was written and not sent, by reader and conversation: closing the
  // panel or going back to the list must not lose it.
  const [drafts] = useState(() => new Map<string, string>());
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const data = session.data;
  // A host that signs in by cookie has no token to tell its users apart by.
  const reader = `${subject}:${(data?.identified && data.email) || ''}`;
  const unread = data?.conversations.filter(c => c.unread).length ?? 0;
  const { refresh } = session;
  const refreshSession = useCallback(() => void refresh(), [refresh]);
  // Merged into another, a conversation goes on there, and so does what they
  // were writing.
  useEffect(() => {
    if (!loaded?.mergedInto) return;
    const { id, mergedInto } = loaded;
    const [from, to] = [`${reader}:${id}`, `${reader}:${mergedInto}`];
    const draft = drafts.get(from);
    drafts.delete(from);
    if (draft) {
      drafts.set(to, [drafts.get(to), draft].filter(Boolean).join('\n\n'));
    }
    setView(view =>
      view.name === 'thread' && view.id === id
        ? { name: 'thread', id: mergedInto }
        : view
    );
  }, [loaded, reader, drafts]);
  const prompts = (!inline && data?.prompts) || NO_PROMPTS;
  const { prompt, dismiss } = usePrompt({
    api: props.api,
    prompts,
    reported: props.reported ?? NOTHING_REPORTED,
    blocked: open || unread > 0,
  });
  const keepToken = (value: string) => {
    token.current = value;
    storage('local')?.setItem(visitorKey(props.api), value);
  };
  const onCreated: ComponentProps<typeof NewMessage>['onCreated'] = (
    id,
    detail
  ) => {
    onEvent?.({ name: 'helpdesk:message-sent', detail });
    refreshSession();
    setView({ name: 'thread', id });
  };

  const offered = (props.types ?? data?.types ?? []).filter(type =>
    data ? data.types.includes(type) : true
  );
  const single = offered.length === 1 ? offered[0] : undefined;
  const inList = (id: string) => {
    const found = data?.conversations.find(c => c.id === id);
    return found ? (found.locked ? 'locked' : 'open') : null;
  };
  const home: View = single ? { name: 'form', type: single } : { name: 'home' };
  // A ticket reports a bug or asks for a feature; the form offers whichever the inbox takes.
  const ticketTypes = offered.filter(
    type => type === 'bug' || type === 'feature'
  );
  const ticket: View = ticketTypes[0]
    ? { name: 'form', type: ticketTypes[0], choices: ticketTypes }
    : offered.length === 1 && offered[0]
      ? { name: 'form', type: offered[0] }
      : { name: 'types' };
  // A message goes in as a question when the inbox takes questions.
  const chatType = offered.includes('question') ? 'question' : offered[0];
  // With one form there is no navigation, so an empty list would be a dead end.
  const emptyList =
    Boolean(single) &&
    view.name === 'list' &&
    data !== null &&
    data.conversations.length === 0;
  useEffect(() => {
    if (emptyList)
      setView(single ? { name: 'form', type: single } : { name: 'home' });
  }, [emptyList, single]);

  // A host's request waits for the session, which says what the inbox offers.
  const [requested, setRequested] = useState<{
    type: string;
    prefill: Prefill;
    wasOpen: boolean;
  } | null>(null);
  const focusForm = useRef(false);
  const isOpen = useRef(open);
  isOpen.current = open;
  useEffect(() => {
    if (!props.openRequest) return;
    const { type, subject, message } = props.openRequest;
    setRequested({
      type: type ?? '',
      prefill: { subject, message },
      wasOpen: isOpen.current,
    });
    setMenuOpen(false);
    setOpen(true);
    refreshSession();
  }, [props.openRequest, refreshSession]);
  const offeredKey = offered.join(',');
  useEffect(() => {
    if (requested === null || !data) return;
    setRequested(null);
    // An inbox with one form names it for the host.
    const type = requested.type || single || '';
    const offeredType = offeredKey.split(',').includes(type);
    // An open panel keeps what the customer is writing: only a form the host
    // names replaces it, and never a thread with its reply.
    if (requested.wasOpen && (!offeredType || view.name === 'thread')) return;
    focusForm.current = true;
    setView(
      offeredType
        ? { name: 'form', type, prefill: requested.prefill }
        : single
          ? { name: 'form', type: single, prefill: requested.prefill }
          : { name: 'home' }
    );
  }, [requested, data, offeredKey, single, view.name]);
  useEffect(() => {
    if (!focusForm.current || view.name !== 'form') return;
    focusForm.current = false;
    // The message is what a form is for, wherever the subject sits.
    const fields = panel.current;
    (
      fields?.querySelector<HTMLElement>('.rt-input') ??
      fields?.querySelector<HTMLElement>('textarea, input')
    )?.focus();
  }, [view]);

  const openPanel = () => {
    // Whoever clicks the launcher beside a prompt means to answer it. One closed
    // before it was answered opens again: its limit keeps it from showing twice.
    if (prompt && chatType) {
      setView(
        single
          ? { name: 'form', type: single, prompt }
          : { name: 'chat', prompt }
      );
    } else if (!('prompt' in view && view.prompt)) {
      setView(home);
    }
    setOpen(true);
    // Closed, it may not have loaded for hours.
    refreshSession();
  };
  const close = useCallback(() => {
    if (inline) return;
    setOpen(false);
    setMenuOpen(false);
    launcher.current?.focus();
  }, [inline]);

  useEffect(() => {
    // On a page it is not opened, so it neither announces that nor takes focus.
    if (!open || inline) return;
    onEvent?.({ name: 'helpdesk:open' });
    const field = (selector: string) =>
      panel.current?.querySelector<HTMLElement>(selector);
    (
      field('.rt-input') ?? field('textarea, input, button.type, button.item')
    )?.focus();
  }, [open, inline, onEvent]);

  const shown =
    view.name === 'thread'
      ? (data?.conversations.find(c => c.id === view.id) ??
        (loaded?.id === view.id ? loaded : undefined))
      : undefined;
  const title =
    view.name === 'form' && view.choices
      ? t('widget.submitTicket')
      : view.name === 'form' && !single
        ? t(`type.${view.type}`)
        : view.name === 'thread'
          ? (shown?.reference ?? '')
          : view.name === 'chat'
            ? t('widget.sendMessage')
            : view.name === 'types'
              ? t('widget.submitTicket')
              : view.name === 'help'
                ? t('widget.docs')
                : (data?.inbox?.title?.[locale] ??
                  (single === 'lead' ? t('type.lead') : t('widget.title')));
  const soleResponder = data?.team.length === 1 ? data.team[0] : undefined;
  const who = soleResponder?.name ?? data?.teamName ?? undefined;
  const promise = data?.nextOpening
    ? openingPromise(t, locale, new Date(data.nextOpening), who)
    : data?.awayUntil
      ? awayPromise(t, locale, new Date(data.awayUntil), who)
      : (data?.inbox?.replyPromise?.[locale] ??
        (who
          ? t('widget.replyPromiseNamed', { name: who })
          : t('widget.replyPromise')));
  const mobile = useMediaQuery('(max-width: 480px)');
  const modal = mobile && !inline;
  // The sheet covers the page, so focus may not stay behind it while there is
  // no field to take it yet, as when a link opens a conversation.
  useEffect(() => {
    const sheet = panel.current;
    if (!open || !modal || !sheet) return;
    const { activeElement } = sheet.getRootNode() as Document | ShadowRoot;
    if (!sheet.contains(activeElement)) sheet.focus();
  }, [open, modal]);

  useEffect(() => {
    // Remember where this visit started while the referrer is still the entry one.
    attribution();
  }, []);

  useEffect(() => {
    if (!open || !mobile || inline) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open, mobile, inline]);
  const notice = data?.notice ?? null;
  const noticeKey = notice && `${notice.title}\n${notice.text}`;
  const noticeShown =
    open &&
    noticeKey !== null &&
    (view.name === 'home' || view.name === 'chat' || view.name === 'form');
  // A screen reader hears a change in a region that was already there, so this
  // fills after the panel is up, and only with a notice it has not read out.
  const [spoken, setSpoken] = useState<Notice | null>(null);
  const heard = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every session brings a new object; only new words count.
  useEffect(() => {
    const fresh = noticeShown && heard.current !== noticeKey;
    setSpoken(fresh ? notice : null);
    if (fresh) heard.current = noticeKey;
  }, [noticeShown, noticeKey]);
  const agentWaiting = data?.agent?.waiting ?? 0;
  const hasConversations = (data?.conversations.length ?? 0) > 0;
  const showBack =
    view.name === 'thread' ||
    view.name === 'chat' ||
    view.name === 'types' ||
    (view.name === 'form' && !single);
  const back: View =
    view.name === 'thread'
      ? { name: 'list' }
      : view.name === 'form' && !view.choices && offered.length > 1
        ? { name: 'types' }
        : home;
  const tab =
    view.name === 'list' || view.name === 'thread'
      ? 'messages'
      : view.name === 'help'
        ? 'help'
        : 'home';
  const showNav =
    !single &&
    data !== null &&
    (view.name === 'home' || view.name === 'list' || view.name === 'help');
  // Home greets in a hero that scrolls with its cards, so the header keeps only Close.
  const hero = data !== null && view.name === 'home' && !single;
  const formType =
    view.name === 'form'
      ? view.type
      : view.name === 'home'
        ? single
        : undefined;

  const agentNote = agentWaiting > 0 &&
    view.name !== 'thread' &&
    view.name !== 'form' &&
    data?.agent && (
      <a className="agent-note" href={data.agent.url}>
        <span className="agent-dot" aria-hidden="true" />
        <span className="agent-note-text">
          {agentWaiting === 1
            ? t('widget.agentWaitingOne')
            : t('widget.agentWaiting', { count: String(agentWaiting) })}
        </span>
        <span className="agent-note-link">{t('widget.agentOpenInbox')}</span>
      </a>
    );

  return (
    <>
      {open && (
        // biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-modal is set only when the role is dialog.
        // biome-ignore lint/a11y/noStaticElementInteractions: as a dialog it takes Escape and Tab; as a page region the handler does nothing.
        <div
          ref={panel}
          className="panel"
          // Only a single-form inbox fits its content; the tabbed panel keeps
          // one height, so it does not jump as the customer moves through it.
          data-fit={
            (single && (view.name === 'home' || view.name === 'form')) ||
            undefined
          }
          data-inline={inline || undefined}
          // Only a conversation has the menu that undoes it.
          data-expanded={(expanded && view.name === 'thread') || undefined}
          role={inline ? 'region' : 'dialog'}
          aria-modal={modal || undefined}
          tabIndex={modal ? -1 : undefined}
          aria-label={title || t('widget.title')}
          onKeyDown={e => {
            if (e.key === 'Escape' && !e.defaultPrevented) close();
            if (e.key === 'Tab' && modal) trapFocus(e);
          }}>
          <div className="sr-only" role="status" lang={spoken?.lang}>
            {spoken?.title && <p>{spoken.title}</p>}
            {spoken?.text && <p>{plainText(spoken.text)}</p>}
          </div>
          <div className="head" data-hero={hero || undefined}>
            <div className="head-row">
              {showBack && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('widget.back')}
                  onClick={() => setView(back)}>
                  <Svg d={Icon.back} />
                </button>
              )}
              {data && view.name === 'thread' && <Avatars team={data.team} />}
              {view.name === 'thread' && title ? (
                <ReferenceLink t={t} id={view.id} reference={title} />
              ) : (
                !hero && <span className="head-title">{title}</span>
              )}
              {view.name === 'thread' && title && (
                <ThreadMenu
                  api={api}
                  t={t}
                  locale={locale}
                  id={view.id}
                  team={data?.teamName ?? null}
                  canShare={(data?.orgs.length ?? 0) > 0}
                  expanded={expanded}
                  // A phone's sheet and a page's region are as large as they get.
                  onExpand={
                    inline || mobile ? undefined : () => setExpanded(!expanded)
                  }
                  onSearch={() => setView({ ...view, query: '' })}
                  open={menuOpen}
                  setOpen={setMenuOpen}
                  viewer={() => tokenSubject(identityToken.current)}
                  onChanged={() => {
                    refreshSession();
                    // The thread listens here, and reloads what the list may not hold.
                    changes.dispatchEvent(
                      new CustomEvent('change', {
                        detail: { conversationId: view.id },
                      })
                    );
                  }}
                  conversation={shown}
                />
              )}
              {!inline && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('widget.close')}
                  onClick={close}>
                  <Svg d={Icon.close} />
                </button>
              )}
            </div>
            {!hero && view.name !== 'thread' && (
              <div className="presence">
                {data && <Avatars team={data.team} />}
                <span>{promise}</span>
              </div>
            )}
          </div>
          {!hero && agentNote}
          {data?.verify?.confirmed &&
            data.email &&
            !hero &&
            view.name !== 'types' &&
            view.name !== 'help' && (
              <VerifiedBar
                api={api}
                t={t}
                inbox={inbox}
                name={data.name}
                email={data.email}
                onChanged={refreshSession}
              />
            )}
          {single && view.name !== 'thread' && hasConversations && (
            <Tabs
              t={t}
              current={view.name === 'list' ? 'list' : 'new'}
              unread={unread > 0}
              onChange={next =>
                setView(next === 'list' ? { name: 'list' } : home)
              }
            />
          )}
          {!data && session.error && (
            <LoadFailed t={t} onRetry={refreshSession} />
          )}
          {hero && (
            <Home
              t={t}
              locale={locale}
              session={data}
              title={title}
              promise={promise}
              note={agentNote}
              searches={recentSearches(props.api)}
              onSearch={query => setView({ name: 'help', query })}
              onChat={() => setView({ name: 'chat' })}
              onTicket={() => setView(ticket)}
              onOpen={id => setView({ name: 'thread', id })}
              onAll={() => setView({ name: 'list' })}
            />
          )}
          {data && view.name === 'types' && (
            <div className="body">
              <div className="types">
                {offered.map(type => (
                  <button
                    key={type}
                    type="button"
                    className="type"
                    onClick={() => setView({ name: 'form', type })}>
                    <strong>{t(`type.${type}`)}</strong>
                    <small>{t(`typeHint.${type}`)}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
          {data && view.name === 'help' && (
            <HelpSearch
              api={api}
              t={t}
              locale={locale}
              query={view.query}
              onQuery={query => setView({ name: 'help', query })}
              onRemember={query => rememberSearch(props.api, query)}
              onAsk={query =>
                setView({
                  name: 'chat',
                  prefill: query.trim()
                    ? { message: `${query.trim()}: ` }
                    : undefined,
                })
              }
            />
          )}
          {data && view.name === 'chat' && chatType && (
            <NewMessage
              key="chat"
              {...props}
              type={chatType}
              kind="chat"
              prefill={view.prefill}
              prompt={view.prompt}
              api={api}
              t={t}
              session={data}
              onToken={keepToken}
              onCreated={onCreated}
            />
          )}
          {data && formType && (
            <NewMessage
              key={view.name === 'form' && view.choices ? 'ticket' : formType}
              {...props}
              type={formType}
              kind="ticket"
              typeChoices={view.name === 'form' ? view.choices : undefined}
              prefill={view.name === 'form' ? view.prefill : undefined}
              prompt={view.name === 'form' ? view.prompt : undefined}
              api={api}
              t={t}
              session={data}
              onToken={keepToken}
              onCreated={onCreated}
            />
          )}
          {view.name === 'list' && data?.conversations.length === 0 && (
            <div className="body empty">
              <Svg d={Icon.messages} />
              <strong>{t('widget.noConversations')}</strong>
              <span className="fine">{t('widget.noConversationsHint')}</span>
            </div>
          )}
          {view.name === 'list' && (data?.conversations.length ?? 0) > 0 && (
            <div className="body" role={single ? 'tabpanel' : undefined}>
              <div className="list">
                {[...(data?.conversations ?? [])]
                  .sort(
                    (a, b) =>
                      Number(b.status === 'pending') -
                      Number(a.status === 'pending')
                  )
                  .map(c => (
                    <button
                      key={c.id}
                      type="button"
                      className={[
                        'item',
                        c.unread && 'unread',
                        c.status === 'pending' && 'your-turn-card',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => setView({ name: 'thread', id: c.id })}>
                      <span className="item-top">
                        {!single && (
                          <span className="kind" aria-hidden="true">
                            <Svg
                              d={c.kind === 'chat' ? Icon.chat : Icon.ticket}
                            />
                          </span>
                        )}
                        <strong>{c.subject ?? t(`type.${c.type}`)}</strong>
                        <span className="fine">
                          {timeAgo(c.lastMessageAt, locale, t)}
                        </span>
                      </span>
                      {(c.locked || previewOf(c)) && (
                        <span className="preview">
                          {c.locked ? t('locked.preview') : previewOf(c)}
                        </span>
                      )}
                      <span className="fine">
                        {c.reference} ·{' '}
                        <span
                          className={
                            c.status === 'pending' ? 'your-turn' : undefined
                          }>
                          {t(`status.${c.status}`)}
                        </span>
                        {!c.own && ` · ${t('thread.shared')}`}
                      </span>
                    </button>
                  ))}
              </div>
            </div>
          )}
          {view.name === 'list' && !single && data && (
            <div className="list-actions">
              <button
                type="button"
                className="primary"
                onClick={() => setView({ name: 'chat' })}>
                <Svg d={Icon.chat} />
                {t('widget.newMessage')}
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setView(ticket)}>
                <Svg d={Icon.ticket} />
                {t('widget.newTicket')}
              </button>
            </div>
          )}
          {/* An invitation is for a visitor, which only the session can tell. */}
          {view.name === 'thread' && (data || !invitation) && (
            <Thread
              key={`${reader}:${view.id}`}
              api={api}
              apiBase={props.api.replace(/\/$/, '')}
              linkFiles={Boolean(data?.identified)}
              t={t}
              locale={locale}
              id={view.id}
              drafts={drafts}
              draftKey={`${reader}:${view.id}`}
              onLoaded={setLoaded}
              listed={inList(view.id)}
              invitation={
                view.id === linked && !data?.identified ? invitation : null
              }
              onToken={keepToken}
              onWrite={() => setView(single ? home : { name: 'chat' })}
              agentUrl={data?.agent?.url}
              query={view.query}
              onQuery={query => {
                setView({ ...view, query });
                if (query === undefined) {
                  panel.current
                    ?.querySelector<HTMLElement>('.menu .icon-btn')
                    ?.focus();
                }
              }}
              email={data?.email ?? null}
              confirm={
                data?.email && data.verify && !data.verify.confirmed
                  ? {
                      inbox,
                      email: data.email,
                      pending: data.verify.pending,
                    }
                  : null
              }
              bookingUrl={data?.inbox?.bookingUrl ?? null}
              confirmation={data?.confirmation ?? null}
              onBook={reference =>
                onEvent?.({
                  name: 'helpdesk:booking-clicked',
                  detail: { reference },
                })
              }
              onSeen={refreshSession}
              changes={changes}
              realtime={Boolean(data?.realtime)}
              who={who ?? null}
              team={data?.teamName ?? null}
              ratingScale={data?.ratingScale ?? 2}
            />
          )}
          {showNav && (
            <Nav
              t={t}
              current={tab}
              help={Boolean(data?.help)}
              unread={unread > 0}
              onChange={next =>
                setView(
                  next === 'messages'
                    ? { name: 'list' }
                    : next === 'help'
                      ? { name: 'help', query: '' }
                      : home
                )
              }
            />
          )}
        </div>
      )}
      {prompts.length > 0 && (
        // Apart from the card: a region has to be there before its text is.
        <div className="sr-only" role="status" lang={prompt?.lang}>
          {prompt && `${t('thread.automated')}: ${plainText(prompt.text)}`}
        </div>
      )}
      {prompt && (
        <section
          className="prompt"
          aria-label={t('thread.automated')}
          onKeyDown={e => {
            if (e.key !== 'Escape') return;
            dismiss();
            launcher.current?.focus();
          }}>
          <p className="fine">{automatedBy(data?.teamName, t)}</p>
          <div lang={prompt.lang}>
            <RichText
              text={prompt.text}
              hosts
              code={text => <CodeBlock text={text} t={t} />}
            />
          </div>
          <button type="button" className="secondary" onClick={openPanel}>
            {t('prompt.reply')}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('prompt.dismiss')}
            onClick={() => {
              dismiss();
              launcher.current?.focus();
            }}>
            <Svg d={Icon.close} />
          </button>
        </section>
      )}
      {!inline && (
        <button
          ref={launcher}
          type="button"
          className="launcher"
          aria-label={
            open
              ? t('widget.close')
              : `${props.label ?? t('widget.open')}${
                  agentWaiting > 0
                    ? ` · ${t('widget.agentWaiting', { count: String(agentWaiting) })}`
                    : ''
                }`
          }
          aria-expanded={open}
          onClick={() => {
            if (open) close();
            else openPanel();
          }}>
          <Svg d={open ? Icon.close : Icon.chat} />
          {!open && props.label && <span>{props.label}</span>}
          {unread > 0 && <span className="badge">{unread}</span>}
          {!open && agentWaiting > 0 && (
            // Quiet on purpose: noticeable to the agent, not to a room watching a demo.
            <span className="agent-dot on-launcher" aria-hidden="true" />
          )}
        </button>
      )}
    </>
  );
}

function Tabs({
  t,
  current,
  unread,
  onChange,
}: {
  t: Translate;
  current: 'new' | 'list';
  unread: boolean;
  onChange: (tab: 'new' | 'list') => void;
}) {
  const tabs = ['new', 'list'] as const;
  return (
    <div
      className="tabs"
      role="tablist"
      onKeyDown={e => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const next = current === 'new' ? 'list' : 'new';
        onChange(next);
        e.currentTarget
          .querySelector<HTMLElement>(`[data-tab="${next}"]`)
          ?.focus();
      }}>
      {tabs.map(tab => (
        <button
          key={tab}
          type="button"
          role="tab"
          data-tab={tab}
          aria-selected={current === tab}
          tabIndex={current === tab ? 0 : -1}
          onClick={() => onChange(tab)}>
          {tab === 'new' ? t('widget.new') : t('widget.messages')}
          {tab === 'list' && unread && <span className="unread-dot" />}
        </button>
      ))}
    </div>
  );
}

type PendingFile = { id: string; blob: Blob; name: string; url?: string };

const CONTEXT_KEYS = [
  'url',
  'title',
  'userAgent',
  'viewport',
  'locale',
  'appVersion',
] as const;

const TECHNICAL = new Set(['bug', 'feature', 'question']);

function AttachButton({
  t,
  disabled,
  onFiles,
}: {
  t: Translate;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label={t('form.attach')}
        title={t('form.attach')}
        disabled={disabled}
        onClick={() => picker.current?.click()}>
        <Svg d={Icon.clip} />
      </button>
      <input
        ref={picker}
        type="file"
        accept={ATTACHABLE}
        multiple
        hidden
        onChange={e => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
    </>
  );
}

const EMOJI_STEPS: Record<string, number> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: EMOJI_COLUMNS,
  ArrowUp: -EMOJI_COLUMNS,
};

const reveal = (el: HTMLElement | null) =>
  el?.scrollIntoView({ block: 'nearest' });

function EmojiButton({
  t,
  disabled,
  onPick,
}: {
  t: Translate;
  disabled?: boolean;
  onPick: (emoji: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { trigger, inside } = useDismiss(open, setOpen);
  const field = useRef<HTMLInputElement>(null);
  // On a touch screen, focus in the field would raise the keyboard over the emoji.
  const touch = useMediaQuery('(pointer: coarse)');
  const found = query.trim() ? searchEmoji(query, t) : null;
  const groups: (readonly [string, string[]])[] = !open
    ? []
    : found
      ? [['', found]]
      : [['frequent', frequentEmoji()], ...EMOJI_GROUPS];

  const pick = (emoji: string) => {
    rememberEmoji(emoji);
    setOpen(false);
    onPick(emoji);
  };

  return (
    <div {...inside} className="emoji">
      <button
        ref={trigger}
        type="button"
        className="icon-btn"
        aria-label={t('emoji.add')}
        title={t('emoji.add')}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setQuery('');
          setOpen(!open);
        }}>
        <Svg d={Icon.smile} />
      </button>
      {open && (
        <div
          // Where the box scrolls with its form, the picker can open below the fold.
          ref={reveal}
          className="emoji-pop"
          role="dialog"
          aria-label={t('emoji.add')}
          onKeyDown={e => {
            const from = e.target;
            const typing = from === field.current;
            if (e.key === 'Enter' && typing) {
              // Left alone, it would submit the message this sits in.
              e.preventDefault();
              if (found?.[0]) pick(found[0]);
              return;
            }
            const by = EMOJI_STEPS[e.key];
            if (!by || (typing && e.key !== 'ArrowDown')) return;
            e.preventDefault();
            const buttons = [
              ...e.currentTarget.querySelectorAll<HTMLElement>('button'),
            ];
            const to = typing ? 0 : buttons.indexOf(from as HTMLElement) + by;
            (to < 0
              ? field.current
              : buttons[Math.min(to, buttons.length - 1)]
            )?.focus();
          }}>
          <label className="search">
            <Svg d={Icon.search} />
            <span className="sr-only">{t('emoji.search')}</span>
            <input
              ref={field}
              type="search"
              placeholder={t('emoji.search')}
              value={query}
              // biome-ignore lint/a11y/noAutofocus: opened by the emoji button to pick or type a name.
              autoFocus={!touch}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <div className="emoji-list">
            {found?.length === 0 && (
              <span className="fine" role="status">
                {t('thread.searchNone')}
              </span>
            )}
            {groups.map(([group, list], first) => (
              <Fragment key={group}>
                {group && (
                  <span className="emoji-group">{t(`emoji.${group}`)}</span>
                )}
                <div className="emoji-grid">
                  {list.map((emoji, index) => (
                    <button
                      key={emoji}
                      type="button"
                      // One stop for Tab; the arrow keys go on from there.
                      tabIndex={first === 0 && index === 0 ? 0 : -1}
                      aria-label={emojiName(emoji, t)}
                      title={emojiName(emoji, t)}
                      onClick={() => pick(emoji)}>
                      {emoji}
                    </button>
                  ))}
                </div>
              </Fragment>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Thumbs({
  files,
  t,
  onRemove,
}: {
  files: { id: string; name: string; url?: string; busy?: boolean }[];
  t: Translate;
  onRemove: (id: string) => void;
}) {
  return (
    <div className="thumbs">
      {files.map(file => (
        <div key={file.id} className="thumb" aria-busy={file.busy}>
          {file.url ? (
            <img src={file.url} alt={file.name} />
          ) : (
            <span>{file.name}</span>
          )}
          <button
            type="button"
            aria-label={t('form.remove')}
            onClick={() => onRemove(file.id)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

type CaptchaApi = {
  render(
    element: HTMLElement,
    options: Record<string, unknown>
  ): string | number;
  reset(id?: string | number): void;
  remove?(id: string | number): void;
};

/**
 * The host's captcha, through any provider with an explicit `render`. Their
 * scripts look for the box in the page itself, so inside the widget's shadow
 * root it lives in the host element's light DOM and shows through a slot.
 */
function Captcha({
  client,
  round,
  onToken,
}: {
  client: { script: string; global: string; siteKey: string };
  /** Bumped to ask for a fresh challenge after a token was refused. */
  round: number;
  onToken: (token: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const slot = useId();
  const widget = useRef<{ api: CaptchaApi; id: string | number } | null>(null);
  const report = useRef(onToken);
  report.current = onToken;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = el.getRootNode();
    const box = document.createElement('div');
    if (root instanceof ShadowRoot) {
      box.slot = slot;
      root.host.appendChild(box);
    } else {
      el.appendChild(box);
    }
    const loaded = [...document.scripts].some(
      script => script.getAttribute('src') === client.script
    );
    if (!loaded) {
      const script = document.createElement('script');
      script.src = client.script;
      script.async = true;
      document.head.appendChild(script);
    }
    let stopped = false;
    const start = () => {
      if (stopped) return;
      const api = (window as unknown as Record<string, CaptchaApi | undefined>)[
        client.global
      ];
      if (typeof api?.render !== 'function') {
        setTimeout(start, 100);
        return;
      }
      widget.current = {
        api,
        id: api.render(box, {
          sitekey: client.siteKey,
          callback: (token: string) => report.current(token),
          'expired-callback': () => report.current(''),
          'error-callback': () => report.current(''),
        }),
      };
    };
    start();
    return () => {
      stopped = true;
      const current = widget.current;
      if (current) current.api.remove?.(current.id);
      widget.current = null;
      box.remove();
    };
  }, [client.script, client.global, client.siteKey, slot]);
  useEffect(() => {
    if (round === 0) return;
    const current = widget.current;
    current?.api.reset(current.id);
  }, [round]);
  return (
    <div ref={ref} className="captcha">
      <slot name={slot} />
    </div>
  );
}

function NewMessage({
  api,
  t,
  session,
  inbox,
  type: initialType,
  typeChoices,
  kind,
  hostContext,
  orgId,
  appVersion,
  errors,
  locale,
  onToken,
  onCreated,
  prefill,
  prompt,
}: Omit<WidgetProps, 'api'> & {
  api: Api;
  t: Translate;
  type: string;
  /** A chat is the message alone; a ticket asks for a subject and, for technical types, the page's details. */
  kind: 'chat' | 'ticket';
  /** Types the customer picks between in the form itself; switching keeps what they wrote. */
  typeChoices?: string[];
  prefill?: Prefill;
  /** The automated message this answers. */
  prompt?: Prompt;
  session: Session;
  onToken: (token: string) => void;
  onCreated: (
    id: string,
    detail: {
      inbox: string;
      type: string;
      segment?: string;
      reference: string;
    }
  ) => void;
}) {
  const [type, setType] = useState(initialType);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  // A host's text goes into the fields the customer has left empty, so it
  // never replaces what they wrote.
  useEffect(() => {
    if (!prefill) return;
    setSubject(s => s || (prefill.subject?.slice(0, 200) ?? ''));
    setBody(b => (b.trim() ? b : (prefill.message ?? b)));
  }, [prefill]);
  const message = useRef<RichEditorHandle>(null);
  // Where addresses are confirmed, the visitor writes first and Send asks for
  // theirs; once it is confirmed, nothing is left to ask.
  const { verify } = session;
  const [name, setName] = useState((verify && session.name) ?? '');
  const [email, setEmail] = useState((verify && session.email) ?? '');
  const [asking, setAsking] = useState(false);
  const [website, setWebsite] = useState('');
  // A visitor's first message carries a token signed when the form opened.
  const formCheck = useRef<Promise<{
    token: string;
    minSeconds: number;
    at: number;
  } | null> | null>(null);
  const askFormToken = useCallback(() => {
    formCheck.current = api<{ token: string; minSeconds: number }>(
      'widget/form'
    ).then(
      r => ({ ...r, at: Date.now() }),
      () => null
    );
  }, [api]);
  useEffect(() => {
    if (!session.identified) askFormToken();
  }, [session.identified, askFormToken]);
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaRound, setCaptchaRound] = useState(0);
  const [captchaMissing, setCaptchaMissing] = useState(false);
  const [segment, setSegment] = useState('');
  const priorities =
    kind === 'ticket' ? (session.inbox?.priorities ?? null) : null;
  const [priority, setPriority] = useState('');
  const [org, setOrg] = useState(
    orgId && session.orgs.some(o => o.id === orgId)
      ? orgId
      : (session.orgs[0]?.id ?? '')
  );
  const [share, setShare] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  // Set once the conversation exists, so a retry after a failed upload sends
  // only the files still pending, not the conversation again.
  const created = useRef<{ id: string; reference: string } | null>(null);
  const [redacting, setRedacting] = useState<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<'idle' | 'sending' | 'error'>('idle');
  // Once the conversation exists only the attachments are left to send.
  const [sent, setSent] = useState(false);
  const [help, setHelp] = useState<
    { title: string; url: string; excerpt?: string }[]
  >([]);
  const technical = kind === 'ticket' && TECHNICAL.has(type);
  const qualify = session.inbox?.qualify;

  // Read once per form: the checkboxes refer to these entries, and the page
  // keeps recording new ones while the form is open.
  const [recent] = useState(errors);
  const context = useMemo(() => {
    return {
      url: location.href,
      title: document.title,
      userAgent: navigator.userAgent,
      viewport: `${innerWidth}×${innerHeight}`,
      // The language they wrote in, which is the one to answer in.
      locale,
      ...(appVersion ? { appVersion } : {}),
      ...(recent.length ? { errors: recent } : {}),
      ...(hostContext && Object.keys(hostContext).length
        ? { host: hostContext }
        : {}),
    };
  }, [recent, appVersion, hostContext, locale]);
  // Errors are page text the person never typed; each is shown and can go,
  // as `errors:<index>`.
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const toggle = (key: string, kept: boolean) =>
    setExcluded(set => {
      const next = new Set(set);
      if (kept) next.delete(key);
      else next.add(key);
      return next;
    });
  const contextKeys = [...CONTEXT_KEYS, 'errors', 'host'].filter(
    key => context[key as keyof typeof context]
  );

  useEffect(() => {
    const q = (subject || body).trim();
    if (!session.help || !technical || q.length < 4) {
      setHelp([]);
      return;
    }
    const timer = setTimeout(() => {
      api<{ results: { title: string; url: string; excerpt?: string }[] }>(
        `widget/help?q=${encodeURIComponent(q.slice(0, 200))}&locale=${locale}`
      )
        .then(r => setHelp(r.results))
        .catch(() => setHelp([]));
    }, 500);
    return () => clearTimeout(timer);
  }, [subject, body, session.help, technical, api, locale]);

  const [refused, setRefused] = useState<
    'form.attachFailed' | 'form.attachLimit' | null
  >(null);
  const addFiles = (added: File[]) => {
    // submit uploads the list it started with, so a file added meanwhile would be lost.
    if (state === 'sending') return;
    const attachable = added.filter(isAttachable);
    const taken = attachable.slice(0, MAX_FILES - files.length);
    setRefused(
      taken.length < attachable.length
        ? 'form.attachLimit'
        : attachable.length < added.length
          ? 'form.attachFailed'
          : null
    );
    setFiles(list => [
      ...list,
      ...taken.map(file => ({
        id: crypto.randomUUID(),
        blob: file,
        name: file.name || 'pasted.png',
        url: file.type.startsWith('image/')
          ? URL.createObjectURL(file)
          : undefined,
      })),
    ]);
  };
  const drop = useFileDrop(session.uploads, addFiles);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    // The editor is not a form control, so an empty message is caught here.
    if (!body.trim()) {
      message.current?.focus();
      return;
    }
    if (verify && !verify.confirmed && !asking && !created.current) {
      setAsking(true);
      return;
    }
    setState('sending');
    try {
      const sent: Record<string, unknown> = technical ? {} : attribution();
      for (const key of contextKeys) {
        if (!technical && key !== 'url' && key !== 'locale') continue;
        if (key === 'errors') {
          const kept = (context.errors ?? []).filter(
            (_, i) => !excluded.has(`errors:${i}`)
          );
          if (kept.length) sent.errors = kept;
        } else if (!technical && key === 'url') {
          // Only a technical form shows the address before it goes.
          sent.url = pageAddress(context.url);
        } else if (!excluded.has(key)) {
          sent[key] = context[key as keyof typeof context];
        }
      }
      if (!created.current) {
        if (session.captcha && !captchaToken) {
          setCaptchaMissing(true);
          setState('idle');
          return;
        }
        const check = async () => {
          const issued = await formCheck.current;
          // Someone quicker than the minimum waits out the rest; nobody sees it.
          const wait = issued
            ? issued.minSeconds * 1000 - (Date.now() - issued.at)
            : 0;
          if (wait > 0) await new Promise(r => setTimeout(r, wait + 50));
          return issued?.token;
        };
        const fields = {
          inbox,
          type,
          kind,
          subject: subject.trim() || undefined,
          body,
          context: sent,
          orgId: org || undefined,
          sharedWithCompany: share,
          segment: segment || undefined,
          priority: priority || undefined,
          prompt: prompt && {
            id: prompt.id,
            text: prompt.text,
            // The session may have brought a newer one since it was shown.
            token: (
              session.prompts?.find(
                p => p.id === prompt.id && p.text === prompt.text
              ) ?? prompt
            ).token,
          },
          ...(session.identified
            ? {}
            : {
                name: name || undefined,
                email: verify?.confirmed ? session.email : email,
                website,
              }),
        };
        const post = async (formToken: string | undefined) =>
          api<{
            conversation: { id: string; reference: string } | null;
            visitorToken?: string;
          }>('widget/conversations', {
            body: {
              ...fields,
              formToken,
              captchaToken: captchaToken || undefined,
            },
          });
        let result: Awaited<ReturnType<typeof post>>;
        try {
          result = await post(session.identified ? undefined : await check());
        } catch (error) {
          if (error instanceof ApiError && error.message === 'Captcha failed') {
            setCaptchaToken('');
            setCaptchaRound(n => n + 1);
            setCaptchaMissing(true);
            setState('idle');
            return;
          }
          // A form left open past a day, or a clock that jumped: one more try with a new token.
          if (
            !(
              error instanceof ApiError && error.message === 'Form check failed'
            )
          )
            throw error;
          askFormToken();
          result = await post(await check());
        }
        if (result.visitorToken) onToken(result.visitorToken);
        if (!result.conversation) {
          setState('idle');
          return;
        }
        created.current = result.conversation;
        setSent(true);
        setAsking(false);
      }
      const { id, reference } = created.current;
      for (const file of files) {
        const started = await api<{
          id: string;
          upload: { url: string; fields: Record<string, string> };
        }>(`widget/conversations/${id}/attachments`, {
          body: {
            filename: file.name,
            contentType: file.blob.type || 'application/octet-stream',
            size: file.blob.size,
          },
        });
        await uploadToStorage(started.upload, file.blob);
        await api(
          `widget/conversations/${id}/attachments/${started.id}/complete`,
          { body: {} }
        );
        setFiles(pending => pending.filter(f => f !== file));
      }
      onCreated(id, {
        inbox,
        type,
        segment: segment || undefined,
        reference,
      });
    } catch {
      setState('error');
    }
  }

  const messageLabel =
    kind === 'ticket' && (type === 'lead' || type === 'bug')
      ? t(`form.message.${type}`)
      : t('form.message');

  // A message and a ticket keep the box being written in at the panel's floor,
  // beside the button that sends it; what qualifies it scrolls above.
  const chat = kind === 'chat';
  const pinned = chat || Boolean(typeChoices);
  const busy = state === 'sending';
  const box = (
    <div className="composer-box">
      {files.length > 0 && (
        <Thumbs
          files={files}
          t={t}
          onRemove={id => {
            setFiles(list => list.filter(f => f.id !== id));
            setRefused(null);
          }}
        />
      )}
      <RichEditor
        ref={message}
        label={messageLabel}
        placeholder={t(
          prompt ? 'thread.reply' : `form.placeholder.${chat ? 'chat' : type}`
        )}
        value={body}
        onChange={setBody}
        t={t}
        toolbar="selection"
        readOnly={sent}
      />
      <div className="composer-bar">
        {session.uploads && (
          <AttachButton t={t} disabled={busy} onFiles={addFiles} />
        )}
        {/* A phone's browser cannot capture the screen. */}
        {session.uploads &&
          technical &&
          'getDisplayMedia' in (navigator.mediaDevices ?? {}) && (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('form.screenshot')}
              title={t('form.screenshot')}
              disabled={busy}
              onClick={async () => {
                try {
                  setRedacting(await captureScreen());
                } catch {
                  // The user declined the browser's capture prompt.
                }
              }}>
              <Svg d={Icon.camera} />
            </button>
          )}
        <EmojiButton
          t={t}
          disabled={busy || sent}
          onPick={emoji => message.current?.insert(emoji)}
        />
        {pinned && (
          <>
            <span className="fine" role="status">
              {busy && t('form.sending')}
            </span>
            {!asking && (
              <button
                type="submit"
                className="send"
                aria-label={t('form.send')}
                disabled={busy}>
                <Svg d={Icon.send} />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
  const messageField = chat ? (
    box
  ) : (
    <div className="field">
      <span aria-hidden="true">{messageLabel}</span>
      {box}
    </div>
  );

  const contactFields = (
    <>
      <label className="field">
        {t('form.workEmail')}
        <input
          type="email"
          required
          value={email}
          // biome-ignore lint/a11y/noAutofocus: Send hands over to this field when it asks for the address.
          autoFocus={asking}
          onChange={e => setEmail(e.target.value)}
          autoComplete="email"
        />
      </label>
      <label className="field">
        {t('form.nameOptional')}
        <input
          type="text"
          value={name}
          onChange={e => setName(e.target.value)}
          autoComplete="name"
        />
      </label>
    </>
  );
  const stopAsking = () => {
    setAsking(false);
    message.current?.focus();
  };

  return (
    <form
      className="form"
      data-dropping={drop.dropping}
      {...drop.zone}
      onSubmit={submit}
      onPaste={event => {
        if (!session.uploads) return;
        const images = [...event.clipboardData.items]
          .map(item => item.getAsFile())
          .filter(file => file !== null)
          .filter(file => file.type.startsWith('image/'));
        if (images.length > 0) addFiles(images);
      }}>
      <div className="body">
        {session.notice && <TeamNotice t={t} notice={session.notice} />}
        <fieldset className="sent-fields" disabled={sent}>
          {prompt ? (
            <div className="msg-row theirs">
              <div className="msg" lang={prompt.lang}>
                <RichText
                  text={prompt.text}
                  hosts
                  code={text => <CodeBlock text={text} t={t} />}
                />
              </div>
              <span className="msg-meta">
                {automatedBy(session.teamName, t)}
              </span>
            </div>
          ) : (
            pinned && (
              <p className="fine">
                {t(chat ? 'form.chatHint' : 'form.referenceHint')}
              </p>
            )
          )}
          {technical && (
            <label className="field">
              {t('form.subjectOptional')}
              <input
                type="text"
                maxLength={200}
                value={subject}
                onChange={e => setSubject(e.target.value)}
              />
            </label>
          )}
          {typeChoices && typeChoices.length > 1 && (
            <fieldset className="field type-choice">
              <legend>{t('form.category')}</legend>
              <div className="segmented">
                {typeChoices.map(choice => (
                  <label key={choice}>
                    <input
                      type="radio"
                      name="support-ticket-type"
                      value={choice}
                      checked={type === choice}
                      onChange={() => setType(choice)}
                    />
                    {choice === 'bug' || choice === 'feature'
                      ? t(`form.category.${choice}`)
                      : t(`type.${choice}`)}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {priorities && priorities.length > 0 && (
            <fieldset className="field choices">
              <legend>{t('form.priority')}</legend>
              {priorities.map(p => (
                <label key={p.value} className="choice">
                  <input
                    type="radio"
                    name="support-priority"
                    value={p.value}
                    checked={priority === p.value}
                    onChange={() => setPriority(p.value)}
                  />
                  <span>
                    <strong>
                      {translated(session.priorityLabels?.[p.value], locale) ??
                        t(`priority.${p.value}`)}
                    </strong>
                    <span className="fine">
                      {' '}
                      {translated(p.description, locale)}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </fieldset>
        {/* Not disabled with the rest once sent: a file that failed can still be removed. */}
        {!pinned && messageField}
        <fieldset className="sent-fields" disabled={sent}>
          {help.length > 0 && (
            <div className="box help">
              <span className="help-heading">{t('form.helpHeading')}</span>
              <ul>
                {help.map(h => (
                  <li key={h.url}>
                    <a href={h.url} target="_blank" rel="noreferrer">
                      <span className="help-title">{h.title}</span>
                      {h.excerpt && (
                        <span className="help-excerpt">{h.excerpt}</span>
                      )}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!session.identified && (
            <>
              {!verify && contactFields}
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                style={{ position: 'absolute', left: '-9999px' }}
                value={website}
                onChange={e => setWebsite(e.target.value)}
              />
            </>
          )}
          {qualify && (
            <fieldset className="field choices">
              <legend>
                {translated(qualify.label, locale)}{' '}
                <span className="hint">{t('form.optional')}</span>
              </legend>
              {qualify.options.map(o => (
                <label key={o.value} className="choice">
                  <input
                    type="radio"
                    name="support-segment"
                    value={o.value}
                    checked={segment === o.value}
                    onChange={() => setSegment(o.value)}
                  />
                  {translated(o.label, locale)}
                </label>
              ))}
            </fieldset>
          )}
          {session.orgs.length > 1 && (
            <label className="field">
              {t('form.organization')}
              <select value={org} onChange={e => setOrg(e.target.value)}>
                {session.orgs.map(o => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {session.orgs.length > 0 && (
            <label className="switch">
              {t('form.share')}
              <input
                type="checkbox"
                role="switch"
                aria-checked={share}
                checked={share}
                onChange={e => setShare(e.target.checked)}
              />
            </label>
          )}
        </fieldset>
        {technical && contextKeys.length > 0 && (
          <fieldset className="sent-fields" disabled={sent}>
            <details className="box context">
              <summary>
                {t('form.contextSummary', {
                  count: String(
                    contextKeys.filter(key =>
                      key === 'errors'
                        ? (context.errors ?? []).some(
                            (_, i) => !excluded.has(`errors:${i}`)
                          )
                        : !excluded.has(key)
                    ).length
                  ),
                })}
                <span className="muted">{t('form.review')}</span>
              </summary>
              <div className="box-body">
                <span className="fine">{t('form.contextHint')}</span>
                {contextKeys.map(key => {
                  const value = context[key as keyof typeof context];
                  if (key === 'errors') {
                    return (context.errors ?? []).map((error, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed while the form is open, and the index is what `excluded` keeps.
                      <label key={`error-${i}`} className="check">
                        <input
                          type="checkbox"
                          checked={!excluded.has(`errors:${i}`)}
                          onChange={e =>
                            toggle(`errors:${i}`, e.target.checked)
                          }
                        />
                        <span>
                          {t('context.errors')}:{' '}
                          <span className="context-value">{error}</span>
                        </span>
                      </label>
                    ));
                  }
                  const label =
                    key === 'host'
                      ? Object.keys(value as object).join(', ')
                      : t(`context.${key}`);
                  const shown = Array.isArray(value)
                    ? `${value.length}`
                    : typeof value === 'object'
                      ? Object.values(value as object).join(', ')
                      : String(value);
                  return (
                    <label key={key} className="check">
                      <input
                        type="checkbox"
                        checked={!excluded.has(key)}
                        onChange={e => toggle(key, e.target.checked)}
                      />
                      <span>
                        {label}: <span className="context-value">{shown}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </details>
          </fieldset>
        )}
      </div>
      <div
        className="footer"
        data-pinned={pinned || undefined}
        data-chat={chat || undefined}>
        {refused && (
          <p className="error" role="alert">
            {t(refused, { max: String(MAX_FILES) })}
          </p>
        )}
        {session.captcha && !sent && (
          <Captcha
            client={session.captcha}
            round={captchaRound}
            onToken={token => {
              setCaptchaToken(token);
              if (token) setCaptchaMissing(false);
            }}
          />
        )}
        {captchaMissing && (
          <p className="error" role="alert">
            {t('form.captcha')}
          </p>
        )}
        {state === 'error' && (
          <p className="error" role="alert">
            {t(sent ? 'form.attachmentsError' : 'form.error')}
          </p>
        )}
        {asking && (
          <fieldset
            className="reach"
            disabled={busy}
            onKeyDown={e => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              stopAsking();
            }}>
            <legend>{t('verify.where')}</legend>
            <p className="fine">{t('verify.whereHint')}</p>
            {contactFields}
            <div className="verify-actions">
              <button type="button" className="secondary" onClick={stopAsking}>
                {t('verify.cancel')}
              </button>
              <button type="submit" className="primary">
                {t('form.send')}
              </button>
            </div>
          </fieldset>
        )}
        {pinned && messageField}
        {!session.identified && session.inbox?.privacyUrl && (
          <p className="fine">
            {t('form.privacy')}{' '}
            <a href={session.inbox.privacyUrl} target="_blank" rel="noreferrer">
              {t('form.privacyLink')}
            </a>
          </p>
        )}
        {!pinned && !asking && (
          <button type="submit" className="primary" disabled={busy}>
            {busy ? t('form.sending') : t('form.send')}
          </button>
        )}
      </div>
      {redacting && (
        <Redactor
          source={redacting}
          t={t}
          onCancel={() => setRedacting(null)}
          onDone={blob => {
            addFiles([new File([blob], 'screenshot.png', { type: blob.type })]);
            setRedacting(null);
          }}
        />
      )}
    </form>
  );
}

type ThreadData = {
  conversation: Summary;
  messages: {
    id: string;
    author: 'contact' | 'agent' | 'system';
    name: string | null;
    own: boolean;
    automated?: boolean;
    body: string;
    createdAt: string;
  }[];
  attachments: {
    id: string;
    messageId: string | null;
    filename: string;
    contentType?: string;
  }[];
};

type Message = ThreadData['messages'][number];

const automatedBy = (team: string | null | undefined, t: Translate) =>
  [team, t('thread.automated')].filter(Boolean).join(' · ');

const nameOf = (m: Message, t: Translate, team: string | null) =>
  m.automated
    ? automatedBy(team, t)
    : m.own
      ? t('thread.you')
      : m.author === 'agent'
        ? (m.name ?? t('thread.support'))
        : m.author === 'contact'
          ? (m.name ?? t('thread.participant'))
          : m.name;

const JOIN_WITHIN = 5 * 60_000;

/** Messages one person sends in a row read as one, with one line about them below the last. */
function joins(a: Message | undefined, b: Message | undefined) {
  return (
    a !== undefined &&
    b !== undefined &&
    !a.automated &&
    !b.automated &&
    a.own === b.own &&
    a.author === b.author &&
    a.name === b.name &&
    new Date(a.createdAt).toDateString() ===
      new Date(b.createdAt).toDateString() &&
    Date.parse(b.createdAt) - Date.parse(a.createdAt) < JOIN_WITHIN
  );
}

function dayOf(date: string, locale: Locale) {
  const day = new Date(date);
  return new Intl.DateTimeFormat(dateLocale(locale), {
    day: 'numeric',
    month: 'long',
    ...(day.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
  }).format(day);
}

/** The conversation as a text file's content. */
function transcriptOf(
  data: ThreadData,
  t: Translate,
  locale: Locale,
  team: string | null
) {
  const files = filesByMessage(data.messages, data.attachments);
  const at = new Intl.DateTimeFormat(dateLocale(locale), {
    dateStyle: 'long',
    timeStyle: 'short',
  });
  return `${[
    [data.conversation.reference, data.conversation.subject]
      .filter(Boolean)
      .join(' · '),
    ...data.messages.map(m =>
      [
        [m.name ?? nameOf(m, t, team), at.format(new Date(m.createdAt))]
          .filter(Boolean)
          .join(' · '),
        plainText(unlabelLinks(m.body)),
        ...(files.get(m.id) ?? []).map(f => `[${f.filename}]`),
      ]
        .filter(Boolean)
        .join('\n')
    ),
  ].join('\n\n')}\n`;
}

/** Looks like the title it is; a click copies it, and as a link it also opens in a new tab. */
function ReferenceLink({
  t,
  id,
  reference,
}: {
  t: Translate;
  id: string;
  reference: string;
}) {
  const [status, setStatus] = useState<'linkCopied' | 'linkFailed' | null>(
    null
  );
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(null), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <span className="head-title">
      <a
        href={linkTo(id)}
        title={t('thread.copyLink')}
        onClick={async e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          try {
            await navigator.clipboard.writeText(linkTo(id));
            setStatus('linkCopied');
          } catch {
            setStatus('linkFailed');
          }
        }}>
        {reference}
      </a>
      <span role="status">{status && t(`thread.${status}`)}</span>
    </span>
  );
}

function ThreadMenu({
  api,
  t,
  locale,
  id,
  team,
  canShare,
  expanded,
  onExpand,
  onSearch,
  conversation,
  open,
  setOpen,
  viewer,
  onChanged,
}: {
  api: Api;
  t: Translate;
  locale: Locale;
  id: string;
  team: string | null;
  canShare: boolean;
  expanded: boolean;
  /** Left out where the panel cannot grow. */
  onExpand?: () => void;
  onSearch: () => void;
  conversation: Summary | undefined;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** Who is signed in at the moment it is called. */
  viewer: () => string;
  onChanged: () => void;
}) {
  const { trigger, inside } = useDismiss(open, setOpen);
  const [failed, setFailed] = useState(false);

  const download = async () => {
    setFailed(false);
    const asked = viewer();
    try {
      const data = await api<ThreadData>(`widget/conversations/${id}`);
      // Whoever signed in meanwhile must not be handed the last person's file.
      if (viewer() !== asked) return;
      const url = URL.createObjectURL(
        new Blob([transcriptOf(data, t, locale, team)], {
          type: 'text/plain;charset=utf-8',
        })
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = `${data.conversation.reference}.txt`;
      link.click();
      // Safari reads the file after the click returns.
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setOpen(false);
      trigger.current?.focus();
    } catch {
      setFailed(true);
    }
  };

  return (
    <div {...inside} className="menu">
      <button
        ref={trigger}
        type="button"
        className="icon-btn"
        aria-label={t('widget.more')}
        aria-expanded={open}
        onClick={() => {
          setFailed(false);
          setOpen(!open);
        }}>
        <Svg d={Icon.more} />
      </button>
      {open && (
        <div className="menu-pop">
          {onExpand && (
            <button
              type="button"
              onClick={() => {
                onExpand();
                setOpen(false);
                trigger.current?.focus();
              }}>
              <Svg d={expanded ? Icon.shrink : Icon.expand} />
              {t(expanded ? 'thread.shrink' : 'thread.expand')}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onSearch();
              setOpen(false);
            }}>
            <Svg d={Icon.search} />
            {t('thread.search')}
          </button>
          <button type="button" onClick={() => void download()}>
            <Svg d={Icon.download} />
            {t('thread.transcript')}
          </button>
          {failed && (
            <p className="error" role="alert">
              {t('thread.transcriptFailed')}
            </p>
          )}
          {canShare && conversation?.own && (
            <label className="switch">
              {t('form.share')}
              <input
                type="checkbox"
                role="switch"
                aria-checked={conversation.sharedWithCompany}
                checked={conversation.sharedWithCompany}
                onChange={async e => {
                  await api(`widget/conversations/${id}`, {
                    method: 'PATCH',
                    body: { sharedWithCompany: e.target.checked },
                  }).catch(() => {});
                  onChanged();
                }}
              />
            </label>
          )}
        </div>
      )}
    </div>
  );
}

function Thread({
  api,
  apiBase,
  linkFiles,
  t,
  locale,
  id,
  drafts,
  draftKey,
  onLoaded,
  listed,
  invitation,
  onToken,
  onWrite,
  agentUrl,
  query,
  onQuery,
  email,
  confirm,
  bookingUrl,
  confirmation,
  onBook,
  onSeen,
  changes,
  realtime,
  who,
  team,
  ratingScale,
}: {
  api: Api;
  apiBase: string;
  /** Only a cookie session can open a plain download link. */
  linkFiles: boolean;
  t: Translate;
  locale: Locale;
  id: string;
  drafts: Map<string, string>;
  draftKey: string;
  onLoaded: (conversation: Summary | null) => void;
  /** How the customer's list holds it, if it does. */
  listed: 'open' | 'locked' | null;
  /** Lets a visitor ask for a code to the address an agent added. */
  invitation: string | null;
  onToken: (token: string) => void;
  onWrite: () => void;
  /** The inbox's conversations, when an agent is looking. */
  agentUrl: string | undefined;
  /** Undefined unless the conversation is being searched. */
  query: string | undefined;
  onQuery: (query: string | undefined) => void;
  email: string | null;
  /** The address a visitor has yet to confirm. */
  confirm: Omit<
    ComponentProps<typeof CodeCard>,
    'api' | 't' | 'onChanged'
  > | null;
  bookingUrl: string | null;
  /** An agent-set text replacing the default confirmation. */
  confirmation: string | null;
  onBook: (reference: string) => void;
  onSeen: () => void;
  changes: EventTarget;
  /** Changes arrive as events, so the poll only covers a dropped stream. */
  realtime: boolean;
  /** Who answers, for the typing line. */
  who: string | null;
  /** The name automated messages go out under. */
  team: string | null;
  ratingScale: 2 | 5;
}) {
  const [polling, setPolling] = useState(true);
  const thread = useResource(
    () => api<ThreadData>(`widget/conversations/${id}`),
    id,
    polling ? (realtime ? 30_000 : 5000) : undefined
  );
  const { refresh } = thread;
  // An agent can remove someone while they have it open, and a merge can close
  // it. A failed look after that says nothing new; only one that works does.
  const [refused, setRefused] = useState<'locked' | 'gone' | null>(null);
  const notFound = statusOf(thread.error) === 404;
  const said = notFound
    ? (thread.error as ApiError).code === 'locked'
      ? 'locked'
      : 'gone'
    : thread.error && (refused === 'locked' || thread.data)
      ? refused
      : null;
  if (said !== refused) setRefused(said);
  const locked = said === 'locked';
  const gone = said !== null;
  useEffect(() => {
    setPolling(!notFound);
    if (notFound) onSeen();
  }, [notFound, onSeen]);
  // Added back, given access, or here with an address confirmed since.
  useEffect(() => {
    if (gone && listed) void refresh();
  }, [gone, listed, refresh]);
  useEffect(() => {
    const onChange = (event: Event) => {
      if (
        (event as CustomEvent<{ conversationId: string }>).detail
          .conversationId === id
      ) {
        void refresh();
      }
    };
    changes.addEventListener('change', onChange);
    return () => changes.removeEventListener('change', onChange);
  }, [changes, id, refresh]);
  const loaded = thread.data;
  const conversation = gone ? null : (loaded?.conversation ?? null);
  useEffect(() => onLoaded(conversation), [conversation, onLoaded]);
  const invited = useRef(false);
  useEffect(() => {
    if (!conversation) return;
    dropInvitation(id);
    // The code's field is gone; without this, focus drops out of the phone sheet's trap.
    if (invited.current) editor.current?.focus();
    invited.current = false;
  }, [conversation, id]);
  const typing = Boolean(loaded?.conversation.typing);
  // Typing lapses on the server without an event, so the thread looks again
  // once it would have, after every load that still shows it.
  useEffect(() => {
    if (!loaded?.conversation.typing) return;
    const timer = setTimeout(() => void refresh(), 7000);
    return () => clearTimeout(timer);
  }, [loaded, refresh]);
  const [reply, setReply] = useState(() => drafts.get(draftKey) ?? '');
  useEffect(() => void drafts.set(draftKey, reply), [drafts, draftKey, reply]);
  // Each keystroke would be a request; one every few seconds keeps the agents' line lit.
  const lastTyping = useRef(0);
  const write = (next: string) => {
    setReply(next);
    const now = Date.now();
    if (!next.trim() || now - lastTyping.current < 3000) return;
    lastTyping.current = now;
    void api(`widget/conversations/${id}/typing`, { body: {} }).catch(() => {});
  };
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolveFailed, setResolveFailed] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const editor = useRef<RichEditorHandle>(null);
  const count = thread.data?.messages.length ?? 0;
  const until = thread.data?.conversation.lastMessageAt;
  const files = useStagedFiles(api, `widget/conversations/${id}/attachments`);
  const canAttach = Boolean(
    thread.data?.conversation.uploads && thread.data.conversation.own
  );
  const drop = useFileDrop(canAttach, files.attach);

  useEffect(() => {
    if (count === 0) return;
    end.current?.scrollIntoView({ block: 'end' });
    // The stream delivers to a hidden tab too, and a reply marked seen there
    // would never be emailed.
    const seen = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', seen);
      void api(`widget/conversations/${id}/seen`, { body: { until } }).then(
        onSeen,
        () => {}
      );
    };
    document.addEventListener('visibilitychange', seen);
    seen();
    return () => document.removeEventListener('visibilitychange', seen);
  }, [count, until, id, api, onSeen]);

  const find = findPattern(query ?? '');
  const attached = filesByMessage(
    loaded?.messages ?? [],
    loaded?.attachments ?? []
  );
  const matches = find
    ? (loaded?.messages ?? []).filter(m =>
        [plainText(m.body), ...(attached.get(m.id) ?? []).map(f => f.filename)]
          .join('\n')
          .match(find)
      )
    : [];
  // The newest match, where the reader already is, until they step away from it.
  const [stepped, setStepped] = useState<string | null>(null);
  const picked = matches.findIndex(m => m.id === stepped);
  const at = picked === -1 ? matches.length - 1 : picked;
  const current = matches[at]?.id;
  const step = (by: number) =>
    setStepped(matches.at((at + by) % matches.length)?.id ?? null);
  const hit = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a longer query can stay on the same message and still has to bring it into view.
  useEffect(() => {
    if (current) hit.current?.scrollIntoView({ block: 'nearest' });
  }, [current, query]);

  const empty = !reply.trim() && files.staged.length === 0;
  const send = async () => {
    if (empty || sending || files.uploading) return;
    setSending(true);
    setFailed(false);
    // Gone from here at once: a thread left and opened again while this sends
    // must not offer the same text a second time.
    drafts.delete(draftKey);
    try {
      await api(`widget/conversations/${id}/messages`, {
        body: {
          body: reply,
          ...(files.staged.length > 0 && {
            attachments: files.staged.map(f => f.id),
          }),
        },
      });
      // Only what was sent: the customer may have gone on writing.
      setReply(current => (current === reply ? '' : current));
      files.unstage(files.staged);
      await thread.refresh();
    } catch (error) {
      // The draft stays in the box so a retry sends the same text.
      if (!drafts.get(draftKey)) drafts.set(draftKey, reply);
      setFailed(true);
      if (statusOf(error) === 404) void thread.refresh();
    } finally {
      setSending(false);
    }
  };

  const resolve = async () => {
    setResolving(true);
    setResolveFailed(false);
    try {
      await api(`widget/conversations/${id}`, {
        method: 'PATCH',
        body: { status: 'resolved' },
      });
      await thread.refresh();
      // The resolve button is gone; without this, focus drops out of the phone sheet's trap.
      editor.current?.focus();
      onSeen();
    } catch {
      setResolveFailed(true);
    } finally {
      setResolving(false);
    }
  };

  // The card held focus; without this it drops out of the phone sheet's trap.
  const reopens = useRef(false);
  useEffect(() => {
    if (!locked && reopens.current && focusIsFree(end.current)) {
      editor.current?.focus();
    }
    reopens.current = locked;
  }, [locked]);

  const data = thread.data;
  // An invitation is for an address of its own, which the locked one need not be.
  const [invalid, setInvalid] = useState(false);
  if (locked && (data || !invitation || invalid)) {
    return (
      <LockedCard
        api={api}
        t={t}
        confirm={confirm}
        onConfirmed={() => {
          void refresh();
          onSeen();
        }}
        onWrite={onWrite}
      />
    );
  }
  if (gone && data) {
    return (
      <Unavailable title={t('thread.gone')} focus>
        <WriteButton t={t} onClick={onWrite} />
      </Unavailable>
    );
  }
  if (gone && invitation) {
    return (
      <InvitationCard
        api={api}
        t={t}
        conversation={id}
        invitation={invitation}
        onToken={token => {
          onToken(token);
          onSeen();
        }}
        onInvalid={() => setInvalid(true)}
        onConfirmed={async () => {
          invited.current = true;
          await refresh();
          onSeen();
        }}
        onWrite={onWrite}
      />
    );
  }
  if (gone) {
    return (
      <Unavailable title={t('thread.unavailable')}>
        {agentUrl ? (
          <a className="secondary" href={`${agentUrl}${id}/`}>
            {t('widget.agentOpenInbox')}
          </a>
        ) : (
          <span className="fine">{t('thread.unavailableHint')}</span>
        )}
      </Unavailable>
    );
  }
  if (!data) {
    return thread.error ? (
      <LoadFailed t={t} onRetry={() => void thread.refresh()} />
    ) : (
      <div className="body" />
    );
  }
  const answered = data.messages.some(m => m.author === 'agent');
  const typed = t(`thread.thanks.${data.conversation.type}`);
  // An unknown type falls back to its own key's last part.
  const thanks = typed === data.conversation.type ? t('thread.thanks') : typed;
  // An automated message may stand above what the customer wrote first.
  const first = data.messages.findIndex(m => !m.automated);
  const opening = data.messages[first];
  const subject = data.conversation.subject;
  // A derived subject is the first message cut short; the bubble below shows it whole.
  const typedSubject =
    subject &&
    !plainText(opening?.body ?? '').startsWith(subject.replace(/…$/, ''))
      ? subject
      : null;
  // Thanks go to the person who asked, not to someone who only reads along.
  const noticed = !answered && opening?.own === true;
  // The receipt notice already says what happens next.
  const status =
    !noticed || data.conversation.status === 'resolved'
      ? t(`status.${data.conversation.status}`)
      : null;

  return (
    <>
      {query !== undefined && (
        <search
          className="find"
          onKeyDown={e => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            onQuery(undefined);
          }}>
          <label className="search">
            <Svg d={Icon.search} />
            <span className="sr-only">{t('thread.search')}</span>
            <input
              type="search"
              placeholder={t('thread.search')}
              value={query}
              // biome-ignore lint/a11y/noAutofocus: the menu's search item hands the typing over to this field.
              autoFocus
              onChange={e => {
                setStepped(null);
                onQuery(e.target.value);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && matches.length > 0)
                  step(e.shiftKey ? 1 : -1);
              }}
            />
            <span className="fine" role="status">
              {find &&
                (matches.length > 0
                  ? t('thread.searchCount', {
                      n: String(at + 1),
                      total: String(matches.length),
                    })
                  : t('thread.searchNone'))}
            </span>
          </label>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('thread.searchPrevious')}
            disabled={matches.length < 2}
            onClick={() => step(-1)}>
            <Svg d={Icon.up} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('thread.searchNext')}
            disabled={matches.length < 2}
            onClick={() => step(1)}>
            <Svg d={Icon.down} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('thread.searchClose')}
            onClick={() => onQuery(undefined)}>
            <Svg d={Icon.close} />
          </button>
        </search>
      )}
      {/* A file dropped on the thread is attached; the composer's button is the keyboard's way. */}
      <div className="body" {...drop.zone}>
        {(typedSubject || status) && (
          <div>
            {typedSubject && (
              <strong className="subject">{typedSubject}</strong>
            )}
            {status && (
              <div
                className="strip"
                role="status"
                data-your-turn={
                  data.conversation.status === 'pending' || undefined
                }>
                {status}
              </div>
            )}
          </div>
        )}
        <div className="msgs">
          {data.messages.map((m, index, all) => {
            const day = dayOf(m.createdAt, locale);
            const previous = all[index - 1];
            // The receipt notice stands between the first message and the next.
            const above =
              (!noticed || index !== first + 1) && joins(previous, m);
            const below =
              (!noticed || index !== first) && joins(m, all[index + 1]);
            return (
              <Fragment key={m.id}>
                {(!previous || dayOf(previous.createdAt, locale) !== day) && (
                  <span className="day">{day}</span>
                )}
                <div
                  className={m.own ? 'msg-row mine' : 'msg-row theirs'}
                  data-above={above || undefined}
                  data-below={below || undefined}>
                  <div
                    className="msg"
                    ref={m.id === current ? hit : undefined}
                    data-hit={m.id === current || undefined}>
                    {m.body && (
                      <RichText
                        text={m.body}
                        hosts={!m.own}
                        find={find ?? undefined}
                        code={(text, shown) => (
                          <CodeBlock text={text} t={t}>
                            {shown}
                          </CodeBlock>
                        )}
                      />
                    )}
                    {attached.has(m.id) && (
                      <div className="msg-files">
                        {attached.get(m.id)?.map(a => {
                          if (!linkFiles)
                            return <span key={a.id}>{a.filename}</span>;
                          const file = `${apiBase}/widget/conversations/${id}/attachments/${a.id}/`;
                          return (
                            <a
                              key={a.id}
                              href={file}
                              target="_blank"
                              rel="noreferrer"
                              title={a.filename}>
                              {isInlineImage(a) ? (
                                <img
                                  className="msg-image"
                                  src={file}
                                  alt={a.filename}
                                  loading="lazy"
                                />
                              ) : (
                                a.filename
                              )}
                            </a>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {!below && (
                    <span className="msg-meta">
                      {[nameOf(m, t, team), timeAgo(m.createdAt, locale, t)]
                        .filter(Boolean)
                        .join(' · ')}
                      {m.author === 'contact' &&
                        all.slice(index + 1).every(n => n.automated) &&
                        data.conversation.agentSeenAt &&
                        Date.parse(data.conversation.agentSeenAt) >=
                          Date.parse(m.createdAt) && (
                          <>
                            {' · '}
                            <span>{t('thread.seen')}</span>
                          </>
                        )}
                    </span>
                  )}
                </div>
                {index === first && noticed && (
                  <div className="notice" role="status">
                    <strong>{thanks}</strong>
                    <span>
                      {confirmation
                        ? confirmation
                            .replaceAll('{email}', email ?? '')
                            .replaceAll(
                              '{reference}',
                              data.conversation.reference
                            )
                        : email
                          ? t('thread.confirmEmail', {
                              email,
                              reference: data.conversation.reference,
                            })
                          : t('thread.confirmHere', {
                              reference: data.conversation.reference,
                            })}
                    </span>
                    {data.conversation.respondBy && (
                      <span>
                        {t('thread.respondBy', {
                          date: new Intl.DateTimeFormat(dateLocale(locale), {
                            weekday: 'long',
                            hour: '2-digit',
                            minute: '2-digit',
                          }).format(new Date(data.conversation.respondBy)),
                        })}
                      </span>
                    )}
                    {bookingUrl && (
                      <span className="book">
                        {t('thread.bookLead')}{' '}
                        <a
                          href={bookingUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => onBook(data.conversation.reference)}>
                          {t('thread.book')}
                        </a>
                      </span>
                    )}
                  </div>
                )}
              </Fragment>
            );
          })}
          {confirm && data.conversation.own && (
            <CodeCard
              {...confirm}
              api={api}
              t={t}
              onChanged={confirmed => {
                onSeen();
                if (!confirmed) return;
                // A merge may have been waiting for this address.
                void refresh();
                // The card is gone; without this, focus drops out of the phone sheet's trap.
                editor.current?.focus();
              }}
            />
          )}
          {typing && (
            <span className="typing" role="status">
              {who
                ? t('thread.typingNamed', { name: who })
                : t('thread.typing')}
            </span>
          )}
        </div>
        <div ref={end} />
      </div>
      <form
        className="composer"
        data-dropping={drop.dropping}
        {...drop.zone}
        onPasteCapture={event => {
          const pasted = canAttach ? pastedFiles(event.clipboardData) : [];
          if (pasted.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          files.attach(pasted);
        }}
        onSubmit={event => {
          event.preventDefault();
          void send();
        }}>
        <div className="composer-box">
          {files.staged.length > 0 && (
            <Thumbs
              files={files.staged.map(f => ({
                id: f.key,
                name: f.name,
                url: f.url,
                busy: !f.id,
              }))}
              t={t}
              onRemove={key =>
                files.unstage(files.staged.filter(f => f.key === key))
              }
            />
          )}
          <RichEditor
            ref={editor}
            className="rt-reply"
            label={t('thread.reply')}
            placeholder={t('thread.reply')}
            value={reply}
            onChange={write}
            t={t}
            toolbar="selection"
            onKeyDown={e => {
              // Enter sends; Shift+Enter breaks the line.
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-bar">
            {canAttach && <AttachButton t={t} onFiles={files.attach} />}
            <EmojiButton
              t={t}
              onPick={emoji => editor.current?.insert(emoji)}
            />
            <button
              type="submit"
              className="send"
              aria-label={failed ? t('thread.retry') : t('thread.send')}
              disabled={sending || empty || files.uploading}>
              <Svg d={Icon.send} />
            </button>
          </div>
        </div>
      </form>
      {failed && (
        <p className="error composer-error" role="alert">
          {t('thread.failed')}
        </p>
      )}
      {files.failed && (
        <p className="error composer-error" role="alert">
          {t('form.attachFailed')}
        </p>
      )}
      {data.conversation.own && data.conversation.status !== 'resolved' && (
        <div className="resolve">
          <button
            type="button"
            disabled={resolving}
            onClick={() => void resolve()}>
            {t('thread.resolve')}
          </button>
        </div>
      )}
      {resolveFailed && (
        <p className="error composer-error" role="alert">
          {t('thread.resolveFailed')}
        </p>
      )}
      {data.conversation.own &&
        (data.conversation.rating ? (
          <p className="fine rating-thanks" role="status">
            {t('rating.thanks')}
          </p>
        ) : (
          data.conversation.status === 'resolved' &&
          !data.conversation.merged && (
            <RatingPrompt
              t={t}
              scale={ratingScale}
              onRate={async body => {
                await api(`widget/conversations/${id}/rating`, { body });
                await thread.refresh();
              }}
            />
          )
        ))}
    </>
  );
}

function Avatars({ team }: { team: Session['team'] }) {
  if (team.length === 0) return null;
  return (
    <span className="avatars" aria-hidden="true">
      {team.map(m =>
        m.avatarUrl ? (
          <img key={m.name} className="avatar" src={m.avatarUrl} alt="" />
        ) : (
          <span key={m.name} className="avatar" title={m.name}>
            {m.initials}
          </span>
        )
      )}
    </span>
  );
}

function TeamNotice({ t, notice }: { t: Translate; notice: Notice }) {
  return (
    <section
      className="team-notice"
      aria-label={t('widget.notice')}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard has to reach a long notice to scroll it.
      tabIndex={0}>
      <Svg d={Icon.info} />
      <div lang={notice.lang}>
        {notice.title && <strong>{notice.title}</strong>}
        {notice.text && (
          <RichText
            text={notice.text}
            code={text => <CodeBlock text={text} t={t} />}
          />
        )}
      </div>
    </section>
  );
}

function LoadFailed({ t, onRetry }: { t: Translate; onRetry: () => void }) {
  return (
    <div className="body">
      <div className="notice notice-danger" role="alert">
        <span>{t('load.failed')}</span>
        <button type="button" className="secondary" onClick={onRetry}>
          {t('thread.retry')}
        </button>
      </div>
    </div>
  );
}

/** Whether nothing else on the page than what surrounds the element holds focus. */
function focusIsFree(element: HTMLElement | null) {
  const root = element?.getRootNode() as Document | ShadowRoot | undefined;
  const held = root?.activeElement ?? document.activeElement;
  return !held || held === document.body || held.contains(element);
}

function takeFocus(element: HTMLElement | null) {
  if (focusIsFree(element)) element?.focus();
}

function Unavailable({
  title,
  focus = false,
  children,
}: {
  title: string;
  /** It replaces what the reader was on. */
  focus?: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus) takeFocus(box.current);
  }, [focus]);
  return (
    <div ref={box} className="body empty" role="alert" tabIndex={-1}>
      <Svg d={Icon.messages} />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

function WriteButton({ t, onClick }: { t: Translate; onClick: () => void }) {
  return (
    <button type="button" className="secondary" onClick={onClick}>
      <Svg d={Icon.chat} />
      {t('widget.sendMessage')}
    </button>
  );
}

/**
 * For someone an agent added who has no account here. The address stays
 * unnamed: the link may have been passed on.
 */
function InvitationCard({
  api,
  t,
  conversation,
  invitation,
  onToken,
  onInvalid,
  onConfirmed,
  onWrite,
}: {
  api: Api;
  t: Translate;
  conversation: string;
  invitation: string;
  onToken: (token: string) => void;
  onInvalid: () => void;
  /** Settles once the conversation was asked for again. */
  onConfirmed: () => Promise<void>;
  onWrite: () => void;
}) {
  const heading = useRef<HTMLElement>(null);
  // The inbox the code belongs to, which the page's own may not be.
  const [inbox, setInbox] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  useEffect(() => takeFocus(heading.current), []);
  const refuse = () => {
    dropInvitation(conversation);
    setInvalid(true);
    onInvalid();
  };
  const send = async () => {
    setBusy(true);
    setFailed('');
    try {
      const answer = await api<{ visitorToken?: string; inbox: string }>(
        'widget/invitation',
        { body: { conversation, invitation } }
      );
      if (answer.visitorToken) onToken(answer.visitorToken);
      setInbox(answer.inbox);
    } catch (error) {
      if (statusOf(error) === 404) refuse();
      else setFailed(sendError(error));
    } finally {
      setBusy(false);
    }
  };
  if (invalid) {
    return (
      <Unavailable title={t('invite.invalid')} focus>
        <span className="fine">{t('invite.invalidHint')}</span>
        <WriteButton t={t} onClick={onWrite} />
      </Unavailable>
    );
  }
  return (
    <div className="body invitation">
      <strong ref={heading} tabIndex={-1}>
        {t('invite.title')}
      </strong>
      {inbox ? (
        <CodeForm
          api={api}
          t={t}
          inbox={inbox}
          email={null}
          pending
          focus
          // Still here after that, the conversation is not theirs any more.
          onConfirmed={() => void onConfirmed().then(refuse)}
        />
      ) : (
        <>
          <p>{t('invite.text')}</p>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void send()}>
            {t('verify.send')}
          </button>
          {failed && (
            <p className="error" role="alert">
              {t(failed)}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/**
 * For a visitor who typed an address and whose conversation a merge joined
 * with somebody's, whom only the address can show to be them.
 */
function LockedCard({
  api,
  t,
  confirm,
  onConfirmed,
  onWrite,
}: {
  api: Api;
  t: Translate;
  /** Null where no code can be sent, or theirs is confirmed and is another. */
  confirm: ComponentProps<typeof Thread>['confirm'];
  onConfirmed: () => void;
  onWrite: () => void;
}) {
  const heading = useRef<HTMLElement>(null);
  useEffect(() => takeFocus(heading.current), []);
  if (!confirm) {
    return (
      <Unavailable title={t('locked.closed')} focus>
        <span className="fine">{t('locked.closedHint')}</span>
        <WriteButton t={t} onClick={onWrite} />
      </Unavailable>
    );
  }
  return (
    <div className="body invitation">
      <strong ref={heading} tabIndex={-1}>
        {t('locked.title')}
      </strong>
      <p>{t('locked.text')}</p>
      <CodeForm
        {...confirm}
        api={api}
        t={t}
        focus={false}
        onConfirmed={onConfirmed}
      />
    </div>
  );
}

const intoView = (element: HTMLElement | null) =>
  element?.scrollIntoView({ block: 'nearest' });

/** A visitor's address, which a new code has to confirm, and once one is confirmed their name. */
function ContactDetails({
  api,
  t,
  inbox,
  name: savedName,
  email: savedEmail,
  onCancel,
  onSaved,
}: {
  api: Api;
  t: Translate;
  inbox: string;
  /** Left out, only the address is asked for. */
  name?: string | null;
  email: string;
  onCancel: () => void;
  /** With the address a code went to, when it changed. */
  onSaved: (email: string | null) => void;
}) {
  const withName = savedName !== undefined;
  const [name, setName] = useState(savedName ?? '');
  const [email, setEmail] = useState(savedEmail);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState('');
  const save = async () => {
    const next = email.trim().toLowerCase();
    setSaving(true);
    setFailed('');
    try {
      if (name.trim() !== (savedName ?? '')) {
        await api('widget/contact', { method: 'PATCH', body: { inbox, name } });
      }
      if (next !== savedEmail) {
        await api('widget/code', { body: { inbox, email: next } });
      }
      onSaved(next === savedEmail ? null : next);
    } catch (error) {
      setFailed(sendError(error));
      setSaving(false);
    }
  };
  return (
    <form
      ref={intoView}
      className="verify"
      aria-label={t(withName ? 'verify.details' : 'verify.change')}
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onCancel();
      }}
      onSubmit={e => {
        e.preventDefault();
        void save();
      }}>
      <label className="field">
        {t('form.workEmail')}
        <input
          type="email"
          required
          value={email}
          // biome-ignore lint/a11y/noAutofocus: opened by a button to change just this.
          autoFocus
          onChange={e => setEmail(e.target.value)}
          autoComplete="email"
        />
      </label>
      {withName && (
        <>
          <p className="fine">{t('verify.changeHint')}</p>
          <label className="field">
            {t('form.nameOptional')}
            <input
              type="text"
              maxLength={200}
              value={name}
              onChange={e => setName(e.target.value)}
              autoComplete="name"
            />
          </label>
        </>
      )}
      {failed && (
        <p className="error" role="alert">
          {t(failed)}
        </p>
      )}
      <div className="verify-actions">
        <button type="button" className="secondary" onClick={onCancel}>
          {t('verify.cancel')}
        </button>
        <button type="submit" className="primary" disabled={saving}>
          {t(withName ? 'verify.save' : 'verify.send')}
        </button>
      </div>
    </form>
  );
}

const statusOf = (error: unknown) =>
  error instanceof ApiError ? error.status : 0;

const sendError = (error: unknown) =>
  statusOf(error) === 429 ? 'verify.tooManySends' : 'form.error';

const CODE_ERRORS: Record<number, string> = {
  400: 'verify.wrong',
  410: 'verify.expired',
  429: 'verify.tooMany',
};

/**
 * Confirms `email` with the code sent to it: the address on file, or one to
 * replace it. Null for an invitation's, which the reader is not told.
 */
function CodeForm({
  api,
  t,
  inbox,
  email,
  pending,
  focus,
  onConfirmed,
  onChange,
}: {
  api: Api;
  t: Translate;
  inbox: string;
  email: string | null;
  pending: boolean;
  /** Take the typing over, when the reader's own click brought this up. */
  focus: boolean;
  onConfirmed: () => void;
  /** Left out, the address cannot be changed. */
  onChange?: () => void;
}) {
  const [code, setCode] = useState('');
  const where = useId();
  const address = email === null ? {} : { email };
  // A code went out from here; a wrong guess does not take it back.
  const [out, setOut] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const waiting = pending || out;
  const run = async (
    work: () => Promise<unknown>,
    done: () => void,
    explain: (error: unknown) => string
  ) => {
    setBusy(true);
    setFailed('');
    setSent(false);
    try {
      await work();
      done();
    } catch (error) {
      setFailed(explain(error));
    } finally {
      setBusy(false);
    }
  };
  const send = () =>
    run(
      () => api('widget/code', { body: { inbox, ...address } }),
      () => {
        setOut(true);
        setSent(true);
      },
      sendError
    );
  const confirm = () =>
    run(
      () => api('widget/code/confirm', { body: { inbox, code, ...address } }),
      onConfirmed,
      error => CODE_ERRORS[statusOf(error)] ?? 'form.error'
    );
  return (
    <form
      className="verify"
      aria-label={t('verify.confirm')}
      onSubmit={e => {
        e.preventDefault();
        void (waiting ? confirm() : send());
      }}>
      <p id={where}>
        {email === null
          ? t('invite.sent')
          : t(waiting ? 'verify.sent' : 'verify.unsent', { email })}
      </p>
      {waiting ? (
        <div className="verify-code">
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            required
            aria-label={t('verify.code')}
            aria-describedby={where}
            // biome-ignore lint/a11y/noAutofocus: only after the reader's own click.
            autoFocus={focus}
            value={code}
            // A code is often pasted with a space in it.
            onChange={e =>
              setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
            }
          />
          <button type="submit" className="primary" disabled={busy}>
            {t('verify.confirm')}
          </button>
        </div>
      ) : (
        <button type="submit" className="primary" disabled={busy}>
          {t('verify.send')}
        </button>
      )}
      {failed && (
        <p className="error" role="alert">
          {t(failed)}
        </p>
      )}
      <div className="verify-links">
        {waiting && (
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => void send()}>
            {t('verify.again')}
          </button>
        )}
        {onChange && (
          <button type="button" className="link" onClick={onChange}>
            {t('verify.change')}
          </button>
        )}
        <span className="fine" role="status">
          {sent && t('verify.resent')}
        </span>
      </div>
    </form>
  );
}

/** In the conversation until the visitor's address is confirmed; it can be ignored. */
function CodeCard({
  onChanged,
  ...props
}: Omit<
  ComponentProps<typeof CodeForm>,
  'email' | 'focus' | 'onConfirmed' | 'onChange'
> & { email: string; onChanged: (confirmed: boolean) => void }) {
  const [editing, setEditing] = useState(false);
  const [touched, setTouched] = useState(false);
  if (editing) {
    return (
      <ContactDetails
        {...props}
        onCancel={() => setEditing(false)}
        onSaved={() => {
          setEditing(false);
          onChanged(false);
        }}
      />
    );
  }
  return (
    <CodeForm
      key={props.email}
      {...props}
      focus={touched}
      onConfirmed={() => onChanged(true)}
      onChange={() => {
        setTouched(true);
        setEditing(true);
      }}
    />
  );
}

/** Who a visitor is known as here, once a code confirmed the address. */
function VerifiedBar({
  onChanged,
  ...props
}: {
  api: Api;
  t: Translate;
  inbox: string;
  name: string | null;
  email: string;
  onChanged: () => void;
}) {
  const { t, email } = props;
  // The new address, while its code is out.
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setNext(null);
    toggle.current?.focus();
  };
  return (
    <div className="verified">
      <div className="verified-row">
        <Svg d={Icon.check} />
        <span role="status">{t('verify.confirmed', { email })}</span>
        <button
          ref={toggle}
          type="button"
          className="link"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}>
          {t('verify.details')}
        </button>
      </div>
      {open &&
        (next ? (
          <CodeForm
            {...props}
            email={next}
            pending
            focus
            onConfirmed={() => {
              onChanged();
              close();
            }}
            onChange={() => setNext(null)}
          />
        ) : (
          <ContactDetails
            {...props}
            onCancel={close}
            onSaved={changed => {
              onChanged();
              if (changed) setNext(changed);
              else close();
            }}
          />
        ))}
    </div>
  );
}

function RatingPrompt({
  t,
  scale,
  onRate,
}: {
  t: Translate;
  /** Good or bad, or a score from 1 to 5. */
  scale: 2 | 5;
  onRate: (body: {
    rating?: 'good' | 'bad';
    score?: number;
    comment: string;
  }) => Promise<void>;
}) {
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const rate = async (value: { rating?: 'good' | 'bad'; score?: number }) => {
    setSending(true);
    setFailed(false);
    try {
      await onRate({ ...value, comment });
    } catch {
      setFailed(true);
      setSending(false);
    }
  };
  return (
    <fieldset className="rating" disabled={sending}>
      <legend>{t('rating.question')}</legend>
      <textarea
        aria-label={t('rating.comment')}
        placeholder={t('rating.comment')}
        maxLength={2000}
        value={comment}
        onChange={e => setComment(e.target.value)}
      />
      {scale === 5 ? (
        <>
          <div className="rating-buttons">
            {[1, 2, 3, 4, 5].map(score => (
              <button
                key={score}
                type="button"
                aria-label={t('rating.score', { score: String(score) })}
                onClick={() => void rate({ score })}>
                {score}
              </button>
            ))}
          </div>
          <span className="fine">{t('rating.scale')}</span>
        </>
      ) : (
        <div className="rating-buttons">
          <button type="button" onClick={() => void rate({ rating: 'good' })}>
            {t('rating.good')}
          </button>
          <button type="button" onClick={() => void rate({ rating: 'bad' })}>
            {t('rating.bad')}
          </button>
        </div>
      )}
      {failed && (
        <p className="error" role="alert">
          {t('rating.failed')}
        </p>
      )}
    </fieldset>
  );
}

function Home({
  t,
  locale,
  session,
  title,
  promise,
  note,
  searches,
  onSearch,
  onChat,
  onTicket,
  onOpen,
  onAll,
}: {
  t: Translate;
  locale: Locale;
  session: Session;
  title: string;
  promise: string;
  note: ReactNode;
  searches: string[];
  onSearch: (query: string) => void;
  onChat: () => void;
  onTicket: () => void;
  onOpen: (id: string) => void;
  onAll: () => void;
}) {
  const hint = useId();
  const firstName = session.name?.trim().split(/\s+/)[0];
  const recent = [...session.conversations]
    .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt))
    .slice(0, 2);
  return (
    <div className="body home">
      <div className="hero">
        <Avatars team={session.team} />
        <p className="hero-title">
          <span>{title}</span>
          <strong>
            {firstName
              ? t('widget.greetingNamed', { name: firstName })
              : t('widget.greeting')}
          </strong>
        </p>
        <p className="hero-promise">{promise}</p>
      </div>
      <div className="cards">
        {note}
        {session.notice && <TeamNotice t={t} notice={session.notice} />}
        {session.help && (
          <label className="search card">
            <Svg d={Icon.search} />
            <span className="sr-only">{t('widget.searchDocs')}</span>
            <input
              type="search"
              placeholder={t('widget.searchDocs')}
              value=""
              onChange={e => onSearch(e.target.value)}
            />
          </label>
        )}
        {recent.length > 0 && (
          <section className="card">
            <div className="card-head">
              <h2 className="card-label">{t('widget.recentMessages')}</h2>
              <button type="button" className="link" onClick={onAll}>
                {t('widget.viewAll')}
              </button>
            </div>
            <ul className="recent">
              {recent.map(c => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={c.unread ? 'entry unread' : 'entry'}
                    onClick={() => onOpen(c.id)}>
                    <span className="entry-icon" aria-hidden="true">
                      <Svg d={c.kind === 'chat' ? Icon.chat : Icon.ticket} />
                    </span>
                    <span className="entry-text">
                      <strong>{c.subject ?? t(`type.${c.type}`)}</strong>
                      <span>{previewOf(c) ?? t(`status.${c.status}`)}</span>
                    </span>
                    <span className="entry-side">
                      {timeAgo(c.lastMessageAt, locale, t, duration)}
                      {c.unread && (
                        <span className="unread-dot">
                          <span className="sr-only">{t('widget.unread')}</span>
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="card">
          <button
            type="button"
            className="entry write"
            aria-label={t('widget.sendMessage')}
            aria-describedby={hint}
            onClick={onChat}>
            <span className="entry-text">
              <strong>{t('widget.sendMessage')}</strong>
              <span id={hint}>{t('widget.sendMessageHint')}</span>
            </span>
            <span className="entry-go">
              <Svg d={Icon.next} />
            </span>
          </button>
          <button type="button" className="entry" onClick={onTicket}>
            <span className="entry-text">
              <strong>{t('widget.submitTicket')}</strong>
            </span>
            <span className="entry-go">
              <Svg d={Icon.next} />
            </span>
          </button>
        </div>
        {session.help && searches.length > 0 && (
          <section className="searches">
            <h2 className="card-label">{t('widget.recentSearches')}</h2>
            <ul className="chips">
              {searches.map(query => (
                <li key={query}>
                  <button type="button" onClick={() => onSearch(query)}>
                    <Svg d={Icon.search} />
                    {query}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

type HelpResult = { title: string; url: string; excerpt?: string };

function HelpSearch({
  api,
  t,
  locale,
  query,
  onQuery,
  onRemember,
  onAsk,
}: {
  api: Api;
  t: Translate;
  locale: Locale;
  query: string;
  onQuery: (query: string) => void;
  onRemember: (query: string) => void;
  onAsk: (query: string) => void;
}) {
  const [results, setResults] = useState<HelpResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  const q = query.trim();
  useEffect(() => {
    setFailed(false);
    if (q.length < 2) {
      setResults(null);
      return;
    }
    setResults(null);
    let current = true;
    const timer = setTimeout(() => {
      api<{ results: HelpResult[] }>(
        `widget/help?q=${encodeURIComponent(q.slice(0, 200))}&locale=${locale}`
      )
        .then(r => current && setResults(r.results))
        .catch(() => current && setFailed(true));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q, api, locale]);

  const ask = (
    <button type="button" className="secondary" onClick={() => onAsk(query)}>
      <Svg d={Icon.chat} />
      {t('widget.askUs')}
    </button>
  );
  return (
    <div className="body help-view">
      <label className="search">
        <Svg d={Icon.search} />
        <span className="sr-only">{t('widget.searchDocs')}</span>
        <input
          type="search"
          placeholder={t('widget.searchDocs')}
          value={query}
          // biome-ignore lint/a11y/noAutofocus: Home's search hands the typing over to this field.
          autoFocus
          onChange={e => onQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') onRemember(query);
          }}
        />
      </label>
      {q.length < 2 ? (
        <span className="fine">{t('widget.searchHint')}</span>
      ) : failed ? (
        <div className="empty">
          <strong>{t('widget.searchFailed')}</strong>
          {ask}
        </div>
      ) : results === null ? (
        <span className="fine" role="status">
          {t('widget.searching')}
        </span>
      ) : results.length === 0 ? (
        <div className="empty">
          <strong>{t('widget.noResults')}</strong>
          <span className="fine">{t('widget.noResultsHint')}</span>
          {ask}
        </div>
      ) : (
        <ul className="results">
          {results.map(r => (
            <li key={r.url}>
              <a
                href={r.url}
                target="_blank"
                rel="noreferrer"
                onClick={() => onRemember(query)}>
                <span className="help-title">
                  {r.title}
                  <Svg d={Icon.external} />
                  <span className="sr-only">{t('widget.opensNewTab')}</span>
                </span>
                {r.excerpt && <span className="help-excerpt">{r.excerpt}</span>}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type NavTab = 'home' | 'messages' | 'help';

function Nav({
  t,
  current,
  help,
  unread,
  onChange,
}: {
  t: Translate;
  current: NavTab;
  help: boolean;
  unread: boolean;
  onChange: (tab: NavTab) => void;
}) {
  const tabs: NavTab[] = [
    'home',
    'messages',
    ...(help ? ['help' as const] : []),
  ];
  return (
    <nav className="nav" aria-label={t('widget.title')}>
      {tabs.map(tab => (
        <button
          key={tab}
          type="button"
          aria-current={current === tab ? 'page' : undefined}
          onClick={() => onChange(tab)}>
          <span className="nav-icon">
            <Svg
              d={
                tab === 'messages' && current === tab
                  ? MESSAGES_SOLID
                  : Icon[tab]
              }
              mark={tab === 'help' ? HELP_MARK : undefined}
            />
            {tab === 'messages' && unread && (
              <span className="nav-dot" aria-hidden="true" />
            )}
          </span>
          {t(`widget.${tab}`)}
          {tab === 'messages' && unread && (
            <span className="sr-only">{t('widget.unread')}</span>
          )}
        </button>
      ))}
    </nav>
  );
}
