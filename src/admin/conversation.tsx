import { useEffect, useId, useRef, useState } from 'react';

import type { HostLink } from '../config';
import { isInlineImage, referencePattern } from '../domain';
import { type ApiError, useResource } from '../ui/api';
import { CodeBlock } from '../ui/code-block';
import {
  ATTACHABLE,
  filesByMessage,
  pastedFiles,
  useFileDrop,
  useStagedFiles,
} from '../ui/files';
import { relativeTime, translated } from '../ui/i18n';
import { plainText, RichText } from '../ui/rich';
import { isMac, RichEditor, type RichEditorHandle } from '../ui/rich-editor';
import { HELPDESK_REMOTE, useAdmin } from './context';
import { MergeDialog } from './merge';
import {
  isReached,
  OthersLink,
  othersText,
  People,
  type Person,
} from './people';
import { ScheduleDialog } from './schedule';
import { meets, ScheduledReply, shownStatus } from './scheduled';
import { formatDelivery, formatSnooze, SnoozeControl } from './snooze';
import {
  Avatar,
  browserLabel,
  DueChip,
  HostLinks,
  humanizeKey,
  LoadError,
  Menu,
  openSection,
  Property,
  paths,
  RatingChip,
  Section,
  Select,
  Skeleton,
  StaleNotice,
  Svg,
  setAsideOn,
  TOAST_LONG,
  useAsideOn,
  useConfirm,
  useKeysOn,
  useQueueOn,
  useShortcuts,
  type Viewer,
  viewingLine,
} from './ui';

type Detail = {
  conversation: {
    id: string;
    reference: string;
    subject: string | null;
    title: string | null;
    customerSubject: string | null;
    type: string;
    status: string;
    /** When the next scheduled reply arrives, and the status the last one brings. */
    heldUntil?: string | null;
    heldStatus?: string | null;
    /** When a reply written now would arrive; null for at once. */
    nextReplyAt?: string | null;
    sharedWithCompany?: boolean;
    priority: string;
    inbox: string;
    assigneeId: string | null;
    companyId: string | null;
    tags: string[];
    tier: string | null;
    channel: string;
    snoozedUntil: string | null;
    mergedIntoId: string | null;
    rating: 'good' | 'bad' | null;
    ratingScore: number | null;
    ratingComment: string | null;
    firstRespondedAt: string | null;
    respondBy: string | null;
    resolveBy: string | null;
    replyBy: string | null;
    slaPausedAt: string | null;
    customerTyping: boolean;
    context: {
      url?: string;
      title?: string;
      userAgent?: string;
      viewport?: string;
      locale?: string;
      appVersion?: string;
      referrer?: string;
      landingPage?: string;
      utm?: Record<string, string>;
      host?: Record<string, string>;
      errors?: string[];
    };
    aiSuggestion: {
      type?: string;
      priority?: string;
      title?: string;
      summary?: string;
      duplicates?: {
        conversationId: string;
        reference: string;
        reason: string;
      }[];
      acceptedAt?: string;
    } | null;
  };
  contact: {
    id: string;
    name: string | null;
    email: string | null;
    verified: boolean;
    locale: string | null;
    tags: string[];
  } | null;
  company: { id: string; name: string } | null;
  suggestedCompany: { id: string; name: string } | null;
  links: HostLink[];
  customerContext: Record<string, string>;
  people: Person[];
  viewers: Viewer[];
  messages: {
    id: string;
    authorType: 'contact' | 'agent' | 'system';
    /** The rule that sent it, for an automated message. */
    automation: string | null;
    body: string;
    internal: boolean;
    verified: boolean | null;
    createdAt: string;
    /** When the customer gets it; null once they have, and for a note. */
    deliverAt?: string | null;
    /** An agent chose that time; it holds back no other reply. */
    timeChosen?: boolean | null;
    agentId?: string | null;
    agentName: string | null;
    contactName: string | null;
  }[];
  attachments: {
    id: string;
    messageId: string | null;
    filename: string;
    contentType: string;
    size: number;
  }[];
  events: TimelineEvent[];
};

type TimelineEvent = {
  id: string;
  kind: string;
  data: Record<string, unknown>;
  agentId: string | null;
  agentName: string | null;
  createdAt: string;
};

export const FREE_MAIL =
  /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|gmx|web|bluewin|proton|protonmail)\./i;

type Unsent = {
  internal: boolean;
  reply: string;
  note: string;
  /** Who the note names, so a restored one still notifies them. */
  mentioned: { id: string; label: string }[];
};

// Storage can be blocked (private windows, site data off) or full; the composer works without it.
function readUnsent(key: string): Unsent {
  try {
    const d = JSON.parse(sessionStorage.getItem(key) ?? '{}');
    return {
      internal: d.internal === true,
      reply: typeof d.reply === 'string' ? d.reply : '',
      note: typeof d.note === 'string' ? d.note : '',
      mentioned: Array.isArray(d.mentioned) ? d.mentioned : [],
    };
  } catch {
    return { internal: false, reply: '', note: '', mentioned: [] };
  }
}

function writeUnsent(key: string, unsent: Unsent) {
  try {
    if (unsent.reply.trim() || unsent.note.trim())
      sessionStorage.setItem(key, JSON.stringify(unsent));
    else sessionStorage.removeItem(key);
  } catch {}
}

export function ConversationView({
  id,
  narrow,
  announce,
}: {
  id: string;
  /** Too narrow for the details beside the thread; they cover it when asked for. */
  narrow: boolean;
  /** Shows a toast that outlives this view, as the queue moves on to the next one. */
  announce: (text: string, ms?: number) => void;
}) {
  const {
    api,
    apiBase,
    t,
    me,
    href,
    navigate,
    route,
    locale,
    inboxName,
    priorityName,
    readOnly,
    queue,
  } = useAdmin();
  const queueOn = useQueueOn();
  const order = queue;
  const position = order.findIndex(r => r.id === id);
  // The next conversation after this one in the inbox's order, wrapping round,
  // passing over any a teammate has open; the list when none is left.
  const advance = () => {
    const after = [
      ...order.slice(position + 1),
      ...order.slice(0, Math.max(position, 0)),
    ];
    const next = after.find(r => r.id !== id && !r.viewed);
    navigate({ ...route, conversation: next?.id ?? '' });
  };
  const detail = useResource(
    () => api<Detail>(`agent/conversations/${id}`),
    id,
    me.realtime ? 30_000 : 5000
  );
  const refreshDetail = detail.refresh;
  useEffect(() => {
    const onRemote = (event: Event) => {
      const change = (event as CustomEvent<{ conversationId: string }>).detail;
      if (change.conversationId === id) void refreshDetail();
    };
    window.addEventListener(HELPDESK_REMOTE, onRemote);
    return () => window.removeEventListener(HELPDESK_REMOTE, onRemote);
  }, [id, refreshDetail]);
  // Typing lapses on the server without an event, so the thread looks again
  // once it would have, after every load that still shows it.
  const latestDetail = detail.data;
  useEffect(() => {
    if (!latestDetail?.conversation.customerTyping) return;
    const timer = setTimeout(() => void refreshDetail(), 7000);
    return () => clearTimeout(timer);
  }, [latestDetail, refreshDetail]);
  // A scheduled reply arrives, and the next one no longer waits, without an event either.
  useEffect(() => {
    if (!latestDetail) return;
    const times = [
      latestDetail.conversation.nextReplyAt,
      ...latestDetail.messages.map(m => m.deliverAt),
    ].flatMap(at => (at ? [Date.parse(at) - Date.now()] : []));
    if (times.length === 0) return;
    const wait = Math.min(...times);
    // Past already by this clock but not by the server's: look again, unhurried.
    // A timer set for more than 24 days fires at once, so a far one goes in steps.
    const timer = setTimeout(
      () => void refreshDetail(),
      wait > 0 ? Math.min(wait + 500, 86_400_000) : 5000
    );
    return () => clearTimeout(timer);
  }, [latestDetail, refreshDetail]);
  // Each keystroke would be a request; one every few seconds keeps the customer's line lit.
  const lastTyping = useRef(0);
  const typing = () => {
    const now = Date.now();
    if (now - lastTyping.current < 3000) return;
    lastTyping.current = now;
    void api(`agent/conversations/${id}/typing`, { body: {} }).catch(() => {});
  };
  const agents = useResource(
    () =>
      api<{
        agents: { id: string; name: string | null; email: string | null }[];
      }>('agent/agents'),
    'agents'
  );
  const canned = useResource(
    () =>
      me.features.canned
        ? api<{ replies: CannedReply[] }>('agent/canned')
        : Promise.resolve({ replies: [] as CannedReply[] }),
    'canned'
  );
  const unsentKey = `helpdesk.draft.${me.agent.id}.${id}`;
  const [unsent, setUnsent] = useState(() => readUnsent(unsentKey));
  useEffect(() => writeUnsent(unsentKey, unsent), [unsentKey, unsent]);
  const { internal, mentioned } = unsent;
  const body = internal ? unsent.note : unsent.reply;
  const setBody = (update: (current: string) => string) =>
    setUnsent(d => {
      const mode = d.internal ? 'note' : 'reply';
      return { ...d, [mode]: update(d[mode]) };
    });
  const setInternal = (next: boolean) =>
    setUnsent(d => ({ ...d, internal: next }));
  const [slashIndex, setSlashIndex] = useState(0);
  const [busy, setBusy] = useState<'send' | 'draft' | 'rewrite' | null>(null);
  const [error, setError] = useState<
    'send' | 'resolve' | 'action' | 'late' | null
  >(null);
  const composer = useRef<RichEditorHandle>(null);
  const confirm = useConfirm(t);
  /** The scheduled reply being rewritten. Here, so a refresh of the thread cannot lose it. */
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(
    null
  );
  const [changingHeld, setChangingHeld] = useState(false);
  /** Whose time is being picked: a scheduled reply's, or that of the one in the composer. */
  const [timing, setTiming] = useState<
    { id: string; at: string } | 'new' | null
  >(null);
  const canAttach = !readOnly && me.uploads;
  const files = useStagedFiles(api, `agent/conversations/${id}/attachments`);
  const { staged, uploading, attach, unstage } = files;
  const drop = useFileDrop(canAttach, attach);
  const picker = useRef<HTMLInputElement>(null);

  const patch = async (values: Record<string, unknown>) => {
    await api(`agent/conversations/${id}`, { method: 'PATCH', body: values });
    await detail.refresh();
  };

  const loaded = detail.data?.conversation;
  const acting = useRef(new Set<string>());
  const act = (values: Record<string, unknown>, done: () => string) => {
    const field = Object.keys(values).join();
    if (acting.current.has(field)) return;
    acting.current.add(field);
    void patch(values)
      .then(() => {
        setError(e => (e === 'action' ? null : e));
        announce(done(), loaded?.heldUntil ? TOAST_LONG : undefined);
      })
      .catch(() => setError('action'))
      .finally(() => acting.current.delete(field));
  };
  const resolve = () =>
    act({ status: 'resolved' }, () =>
      loaded?.heldUntil
        ? t('admin.resolveScheduled')
        : t('admin.resolvedToast', { reference: loaded?.reference ?? '' })
    );

  // What was scheduled before this load and is no longer: it went out, or a teammate deleted it.
  const messages = latestDetail?.messages;
  const scheduled = useRef<string[]>([]);
  const editingLatest = useRef(editing);
  editingLatest.current = editing;
  useEffect(() => {
    if (!messages) return;
    const gone = scheduled.current.filter(
      heldId => !messages.some(m => m.id === heldId && m.deliverAt)
    );
    scheduled.current = messages.flatMap(m => (m.deliverAt ? [m.id] : []));
    if (gone.some(heldId => messages.some(m => m.id === heldId)))
      announce(t('admin.scheduledSent'));
    const open = editingLatest.current;
    if (!open || !gone.includes(open.id)) return;
    setEditing(null);
    if (messages.find(m => m.id === open.id)?.body === open.text) return;
    setUnsent(d => ({
      ...d,
      internal: false,
      reply: d.reply.trim() ? `${d.reply}\n\n${open.text}` : open.text,
    }));
    setError('late');
    requestAnimationFrame(() => composer.current?.focus());
  }, [messages, announce, t]);

  const changeHeld = async (
    messageId: string,
    init: { method?: string; body?: unknown },
    path = '',
    gone = () => announce(t('admin.scheduledGone'))
  ) => {
    if (changingHeld) return null;
    setChangingHeld(true);
    setError(null);
    try {
      return await api<{ deliverAt?: string }>(
        `agent/conversations/${id}/messages/${messageId}${path}`,
        init
      );
    } catch (e) {
      if ((e as ApiError).status === 409 || (e as ApiError).status === 404)
        gone();
      else setError('action');
      return null;
    } finally {
      setChangingHeld(false);
    }
  };
  const sendHeld = async (messageId: string) => {
    await changeHeld(messageId, { body: {} }, '/send');
    await detail.refresh();
  };
  const saveHeld = async () => {
    if (!editing) return;
    const saved = await changeHeld(
      editing.id,
      { method: 'PATCH', body: { body: editing.text } },
      '',
      // Its author's text is on its way to the reply box, which says so.
      () => {}
    );
    // What was typed while it was on its way is yet to be saved.
    if (saved)
      setEditing(now =>
        now?.id === editing.id && now.text === editing.text ? null : now
      );
    await detail.refresh();
  };
  const retime = async (messageId: string, deliverAt: string) => {
    const now = await changeHeld(messageId, {
      method: 'PATCH',
      body: { deliverAt },
    });
    if (now)
      announce(
        t('admin.scheduledToast', {
          date: formatDelivery(now.deliverAt ?? deliverAt, locale),
        }),
        TOAST_LONG
      );
    await detail.refresh();
  };
  const deleteHeld = async (messageId: string) => {
    if (!(await confirm.ask(t('admin.scheduledDeleteConfirm')))) return;
    const shown = [
      ...(root.current?.querySelectorAll<HTMLElement>('.sa-msg') ?? []),
    ];
    const before =
      shown[shown.findIndex(el => el.dataset.message === messageId) - 1];
    if (await changeHeld(messageId, { method: 'DELETE' }))
      announce(t('admin.scheduledDeleted'));
    await detail.refresh();
    before?.focus();
  };
  const keysOn = useKeysOn();
  const compose = (note: boolean) => {
    setInternal(note);
    composer.current?.focus();
  };
  useShortcuts(
    loaded && readOnly
      ? { s: queueOn ? advance : undefined }
      : loaded
        ? {
            e: () => shownStatus(loaded) !== 'resolved' && resolve(),
            a: () =>
              loaded.assigneeId !== me.agent.id &&
              act({ assigneeId: me.agent.id }, () => t('admin.assignedToYou')),
            r: () => compose(false),
            n: () => compose(true),
            s: queueOn ? advance : undefined,
          }
        : {}
  );
  const asideOn = useAsideOn();
  const [covering, setCovering] = useState(false);
  const aside = narrow ? covering : asideOn;
  const [merging, setMerging] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Optional: jsdom has no layout and so does not implement it.
    root.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const asideToggle = useRef<HTMLButtonElement>(null);
  const asideId = useId();
  const holdId = useId();
  const peopleSection = useRef<HTMLDetailsElement>(null);
  const showPeople = () => {
    openSection('participants');
    peopleSection.current?.scrollIntoView?.({ block: 'nearest' });
    peopleSection.current?.querySelector('summary')?.focus();
  };
  const toggleAside = () => {
    if (narrow) setCovering(!aside);
    else setAsideOn(!aside);
    if (aside) asideToggle.current?.focus();
  };

  const data = detail.data;
  if (detail.error && !data)
    return <LoadError t={t} onRetry={detail.refresh} />;
  if (!data)
    return <Skeleton kind="thread" aside={aside} label={t('admin.loading')} />;
  const c = data.conversation;
  const status = shownStatus(c);
  const later = internal ? null : (c.nextReplyAt ?? null);
  const removedContact = data.people.some(p => p.main && p.removedAt);
  const noReaders =
    data.people.length > 0 &&
    !data.people.some(p => isReached(p, me.email)) &&
    !(c.sharedWithCompany && c.companyId);

  const send = async (resolve: boolean, sendAt?: string) => {
    if (!body.trim() || busy || uploading) return;
    setBusy('send');
    setError(null);
    let deliverAt: string | null | undefined;
    try {
      const notify = internal
        ? mentioned.filter(m => body.includes(`@${m.label}`)).map(m => m.id)
        : [];
      const sent = await api<{ deliverAt?: string | null }>(
        `agent/conversations/${id}/messages`,
        {
          body: {
            body,
            internal,
            ...(notify.length > 0 && { notify }),
            ...(staged.length > 0 && { attachments: staged.map(f => f.id) }),
            ...(sendAt && { deliverAt: sendAt }),
          },
        }
      );
      deliverAt = sent.deliverAt;
    } catch {
      setError('send');
      setBusy(null);
      return;
    }
    // Sent: the text must not stay behind to be sent twice. Storage is cleared
    // directly, as the agent may have left and the state update would be lost.
    // Whoever went on writing meanwhile keeps what they have.
    const mode = internal ? 'note' : 'reply';
    const clear = (d: Unsent): Unsent =>
      d[mode] === body
        ? { ...d, [mode]: '', ...(internal && { mentioned: [] }) }
        : d;
    writeUnsent(unsentKey, clear(readUnsent(unsentKey)));
    setUnsent(clear);
    unstage(staged);
    try {
      if (resolve) await patch({ status: 'resolved' });
      else await detail.refresh();
      if (deliverAt)
        announce(
          t(resolve ? 'admin.scheduledResolveToast' : 'admin.scheduledToast', {
            date: formatDelivery(deliverAt, locale),
          }),
          TOAST_LONG
        );
      else announce(t('thread.sent'));
      // A note leaves the customer waiting, so only a reply moves the queue on,
      // and only an agent who is still here.
      if (queueOn && !internal && root.current) advance();
    } catch {
      setError('resolve');
      await detail.refresh().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  };

  const contactLocale = data.contact?.locale?.slice(0, 2).toLowerCase();
  // Replies in the customer's language first, then language-neutral ones.
  const replies = [...(canned.data?.replies ?? [])].sort(
    (a, b) =>
      Number(b.locale === contactLocale) - Number(a.locale === contactLocale) ||
      Number(!b.locale) - Number(!a.locale)
  );
  const slash = /^\/(\S*)$/.exec(body);
  const slashMatches = slash
    ? replies
        .filter(r =>
          r.title.toLowerCase().includes((slash[1] ?? '').toLowerCase())
        )
        .slice(0, 6)
    : [];
  const at = internal ? /(?:^|\s)@([^\s@]*)$/.exec(body) : null;
  const query = at?.[1]?.toLowerCase() ?? '';
  // The editor trims the space after an inserted name; a finished mention stays closed.
  const finished = mentioned.some(m => m.label.toLowerCase() === query);
  const atMatches =
    at && !finished
      ? (agents.data?.agents ?? [])
          .filter(a => a.id !== me.agent.id)
          .map(a => ({ id: a.id, label: a.name ?? a.email ?? '' }))
          .filter(a => a.label.toLowerCase().includes(query))
          .slice(0, 6)
      : [];
  const mention = (agent: { id: string; label: string }) => {
    setBody(current => current.replace(/@[^\s@]*$/, `@${agent.label} `));
    setUnsent(d =>
      d.mentioned.some(m => m.id === agent.id)
        ? d
        : { ...d, mentioned: [...d.mentioned, agent] }
    );
  };
  const picks = slashMatches.length > 0 ? slashMatches : atMatches;
  const insert = (text: string) => {
    setBody(current =>
      /^\/\S*$/.test(current) || !current ? text : `${current}\n\n${text}`
    );
    setSlashIndex(0);
    requestAnimationFrame(() => composer.current?.focus());
  };
  const references = referencePattern(me.referencePrefix, me.referenceFormat);
  const firstName = data.contact?.name?.split(/\s+/)[0] ?? '';
  // Canned replies may say {firstName} and {reference}.
  const fill = (text: string) =>
    text
      .replaceAll('{firstName}', firstName)
      .replaceAll('{reference}', c.reference);

  const suggestion = c.aiSuggestion;
  // A title the team already set, by hand or by accepting, is not up for re-suggestion.
  const suggestionTitleChange = Boolean(
    suggestion?.title && !c.title && suggestion.title !== c.subject
  );
  const suggestionChanges =
    suggestion && !suggestion.acceptedAt
      ? [
          suggestion.type && suggestion.type !== c.type
            ? `${t(`agentType.${c.type}`)} → ${t(`agentType.${suggestion.type}`)}`
            : null,
          suggestion.priority && suggestion.priority !== c.priority
            ? `${priorityName(c.priority)} → ${priorityName(suggestion.priority)}`
            : null,
          suggestionTitleChange
            ? `${t('admin.title')}: ${suggestion.title}`
            : null,
        ].filter(Boolean)
      : [];
  const answered = data.messages.some(m => m.authorType === 'agent');
  // Triage is for the first look; once answered, only a type or priority change still matters.
  const showSuggestion =
    suggestion &&
    !suggestion.acceptedAt &&
    (answered
      ? suggestionChanges.length > (suggestionTitleChange ? 1 : 0)
      : suggestionChanges.length > 0 ||
        (suggestion.duplicates?.length ?? 0) > 0);
  const domain = data.contact?.email?.split('@')[1];
  const context = c.context;
  const agentLabel = (agentId: unknown) => {
    if (!agents.data && !agents.error) return '…';
    const agent = agents.data?.agents.find(a => a.id === agentId);
    return agent?.name ?? agent?.email ?? t('event.formerAgent');
  };
  const contactName = (contactId: unknown) => {
    const contact = data.people.find(p =>
      p.contactIds.includes(String(contactId))
    );
    return contact?.name ?? contact?.email;
  };
  const eventText = (e: TimelineEvent) => {
    const name = e.agentId
      ? (e.agentName ?? agentLabel(e.agentId))
      : t('event.system');
    const to = e.data.to;
    const from = e.data.from;
    switch (e.kind) {
      case 'status':
        if (e.agentId) {
          return t('event.status', { name, to: t(`agentStatus.${to}`) });
        }
        return e.data.by === 'customer'
          ? to === 'resolved'
            ? t('event.resolvedByCustomer')
            : t('event.reopenedByRating')
          : t('event.statusAuto', { to: t(`agentStatus.${to}`) });
      case 'priority':
        return t('event.priority', { name, to: priorityName(String(to)) });
      case 'tier':
        return to
          ? t('event.tier', { name, to: String(to) })
          : t('event.tierCleared', { name });
      case 'sla.warning':
      case 'sla.breach':
        return t(
          e.kind === 'sla.breach' ? 'event.slaBreach' : 'event.slaWarning',
          {
            target: t(`event.target.${e.data.target}`),
            date: formatSnooze(String(e.data.due), locale),
          }
        );
      case 'type':
        return t('event.type', { name, to: t(`agentType.${to}`) });
      case 'inbox':
        return t('event.inbox', { name, to: inboxName(String(to)) });
      case 'assigneeId':
        return to
          ? t('event.assigned', { name, to: agentLabel(to) })
          : t('event.unassigned', { name });
      case 'title':
        return to
          ? t('event.title', { name, to: String(to) })
          : t('event.titleCleared', { name });
      case 'tags': {
        const before = (from ?? []) as string[];
        const after = (to ?? []) as string[];
        const added = after.filter(tag => !before.includes(tag));
        const removed = before.filter(tag => !after.includes(tag));
        return [
          added.length > 0 &&
            t('event.tagsAdded', { name, tags: added.join(', ') }),
          removed.length > 0 &&
            t('event.tagsRemoved', { name, tags: removed.join(', ') }),
        ]
          .filter(Boolean)
          .join(' · ');
      }
      case 'snoozedUntil':
        return to
          ? t('event.snoozed', {
              name,
              date: formatSnooze(String(to), locale),
            })
          : e.agentId
            ? t('event.unsnoozed', { name })
            : // A customer's resolve ends the snooze; its status line says so.
              e.data.by === 'customer'
              ? null
              : t('event.woken');
      case 'reopened':
        return t('event.reopened');
      case 'merged.into':
        return t('event.mergedInto', {
          name,
          reference: String(e.data.reference),
        });
      case 'merged.from':
        return t('event.mergedFrom', {
          name,
          reference: String(e.data.reference),
        });
      case 'rating':
        return t(`event.rated.${to}`);
      case 'suggestion.accepted':
        return t('event.suggestionAccepted', { name });
      case 'suggestion.dismissed':
        return t('event.suggestionDismissed', { name });
      case 'participant.added': {
        const contact = contactName(e.data.contactId);
        if (e.agentId) {
          return t('event.participant', {
            name,
            contact: contact ?? t('event.unknownContact'),
          });
        }
        return contact
          ? t('event.participantAuto', { contact })
          : t('event.participantAutoUnknown');
      }
      case 'participant.removed':
        return t('event.participantRemoved', {
          name,
          contact: contactName(e.data.contactId) ?? t('event.unknownContact'),
        });
      case 'reply.sent-now':
        return t('event.replySentNow', { name });
      case 'reply.edited':
        return t('event.replyEdited', { name });
      case 'reply.rescheduled':
        return t('event.replyRescheduled', {
          name,
          date: formatSnooze(String(to), locale),
        });
      case 'reply.deleted':
        return t('event.replyDeleted', { name });
      case 'mentioned':
        return t('event.mentioned', {
          name,
          to: ((e.data.agentIds ?? []) as string[]).map(agentLabel).join(', '),
        });
      case 'email.sent':
        return t(`event.email.${e.data.kind}`, {
          to: ((to ?? []) as string[]).join(', '),
        });
      default:
        return null;
    }
  };
  // A stable sort keeps a message ahead of the events it caused.
  const timeline = [
    ...data.messages.map(m => ({ at: m.deliverAt ?? m.createdAt, message: m })),
    ...data.events.map(e => ({ at: e.createdAt, event: e })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // Said on the last one, beside the reply box; one written since answers them.
  const held = data.messages.filter(m => m.deliverAt);
  /** Those held for the least wait, which keep their order. */
  const queued = held.filter(m => !m.timeChosen);
  const crossed = data.messages.some(
    o =>
      o.authorType === 'contact' && held.every(m => o.createdAt > m.createdAt)
  )
    ? held.at(-1)
    : undefined;
  const attached = filesByMessage(data.messages, data.attachments);
  /** A deadline: counting down, or its date while the clock rests or a scheduled reply meets it. */
  const due = (dueAt: string, paused = false) =>
    paused || meets(c, dueAt) ? (
      <span className="sa-pill" data-tone="muted">
        {formatSnooze(dueAt, locale)}
      </span>
    ) : (
      <DueChip t={t} locale={locale} dueAt={dueAt} />
    );
  const mergedInto = c.mergedIntoId && {
    id: c.mergedIntoId,
    reference: String(
      data.events.find(e => e.kind === 'merged.into')?.data.reference ?? ''
    ),
  };

  return (
    // A file dropped anywhere on the conversation is attached; Attach file is the keyboard's way.
    <div
      className="sa-convo"
      ref={root}
      data-narrow={narrow || undefined}
      data-dropping={drop.dropping}
      {...drop.zone}>
      <header className="sa-convo-head">
        <div className="sa-convo-title">
          <a
            className="sa-btn sa-ghost sa-icon sa-back"
            href={href({ ...route, conversation: '' })}
            aria-label={t('admin.inbox')}
            onClick={e => {
              e.preventDefault();
              navigate({ ...route, conversation: '' });
            }}>
            <Svg d={paths.back} />
          </a>
          <h2>
            <TitleEditor
              value={c.subject ?? ''}
              fallback={t(`agentType.${c.type}`)}
              readOnly={readOnly}
              onSave={subject => patch({ subject })}
            />
          </h2>
          {queueOn && position >= 0 && (
            <span className="sa-queue">
              <span className="sa-muted">
                {t('admin.queuePosition', {
                  index: String(position + 1),
                  count: String(order.length),
                })}
              </span>
              <button
                type="button"
                className="sa-btn"
                aria-keyshortcuts={keysOn ? 'S' : undefined}
                onClick={advance}>
                {t('admin.skip')}
              </button>
            </span>
          )}
          {!c.mergedIntoId && !readOnly && (
            <Menu
              label={t('widget.more')}
              className="sa-btn sa-ghost sa-icon"
              button={<Svg d={paths.more} />}>
              {close => (
                <button
                  type="button"
                  className="sa-btn sa-ghost"
                  onClick={() => {
                    close();
                    setMerging(true);
                  }}>
                  {t('admin.mergeInto')}
                </button>
              )}
            </Menu>
          )}
          <button
            ref={asideToggle}
            type="button"
            className="sa-btn sa-ghost sa-icon"
            aria-label={t(aside ? 'admin.hideDetails' : 'admin.showDetails')}
            title={t(aside ? 'admin.hideDetails' : 'admin.showDetails')}
            aria-expanded={aside}
            aria-controls={asideId}
            onClick={toggleAside}>
            <Svg d={paths.panel} />
          </button>
        </div>
        <div className="sa-convo-sub">
          <p className="sa-fine">
            <span className="num">{c.reference}</span>
            {data.contact &&
              ` · ${[
                data.contact.name ?? data.contact.email ?? '',
                removedContact && `(${t('admin.removed')})`,
                othersText(t, data.people),
              ]
                .filter(Boolean)
                .join(' ')}`}
            {c.title && c.customerSubject && c.customerSubject !== c.title && (
              <> · {t('admin.customerSees', { subject: c.customerSubject })}</>
            )}
          </p>
          {!readOnly && (
            <div className="sa-convo-actions">
              <SnoozeControl
                until={c.snoozedUntil ?? null}
                onSave={async snoozedUntil => {
                  await api(`agent/conversations/${id}`, {
                    method: 'PATCH',
                    body: { snoozedUntil },
                  });
                  await detail.refresh();
                }}
              />
              {c.assigneeId !== me.agent.id && (
                <button
                  type="button"
                  className="sa-btn"
                  aria-keyshortcuts={keysOn ? 'A' : undefined}
                  onClick={() =>
                    act({ assigneeId: me.agent.id }, () =>
                      t('admin.assignedToYou')
                    )
                  }>
                  {t('admin.keyAssign')}
                </button>
              )}
              {status === 'resolved' ? (
                <button
                  type="button"
                  className="sa-btn"
                  onClick={() =>
                    act({ status: 'open' }, () => t('admin.saved'))
                  }>
                  {t('admin.reopen')}
                </button>
              ) : (
                <button
                  type="button"
                  className="sa-btn"
                  aria-keyshortcuts={keysOn ? 'E' : undefined}
                  onClick={resolve}>
                  <Svg d={paths.check} />
                  {t('admin.keyResolve')}
                </button>
              )}
            </div>
          )}
        </div>
        {data.viewers.length > 0 && (
          <p className="sa-fine sa-viewing">
            <span className="sa-viewers">
              {data.viewers.map(v => (
                <Avatar key={v.id} name={v.name} agent />
              ))}
            </span>
            {viewingLine(t, data.viewers)}
          </p>
        )}
        {mergedInto && (
          <p className="sa-fine" role="status">
            <a
              href={href({ conversation: mergedInto.id })}
              onClick={e => {
                e.preventDefault();
                navigate({ conversation: mergedInto.id });
              }}>
              {t('admin.mergedInto', { reference: mergedInto.reference })}
            </a>
          </p>
        )}
      </header>
      <div className="sa-convo-body">
        <div className="sa-scroll">
          <div className="sa-thread">
            {timeline.map(item => {
              if ('event' in item) {
                const text = eventText(item.event);
                return (
                  text && (
                    <p key={item.event.id} className="sa-event">
                      <span>{text}</span> ·{' '}
                      <time
                        dateTime={item.at}
                        title={formatSnooze(item.at, locale)}>
                        {relativeTime(item.at, locale)}
                      </time>
                    </p>
                  )
                );
              }
              const m = item.message;
              const files = attached.get(m.id);
              const note = m.internal && !m.deliverAt;
              const name =
                m.authorType === 'agent'
                  ? (m.agentName ?? t('thread.support'))
                  : m.authorType === 'system'
                    ? t('admin.automated')
                    : (m.contactName ?? data.contact?.email ?? '');
              const bubble = (
                <div className="sa-msg-body">
                  <RichText
                    text={m.body}
                    hosts={m.authorType !== 'agent'}
                    code={text => <CodeBlock text={text} t={t} />}
                    references={references}
                    reference={reference => (
                      <a
                        href={href({ q: reference, status: 'any' })}
                        onClick={e => {
                          e.preventDefault();
                          navigate({ q: reference, status: 'any' });
                        }}>
                        {reference}
                      </a>
                    )}
                  />
                </div>
              );
              const listed = files && (
                <div className="sa-msg-files">
                  {files.map(a => {
                    const file = `${apiBase}/agent/conversations/${id}/attachments/${a.id}/`;
                    return (
                      <a
                        key={a.id}
                        href={file}
                        target="_blank"
                        rel="noreferrer"
                        title={a.filename}>
                        {isInlineImage(a) ? (
                          <img
                            className="sa-msg-image"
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
              );
              return (
                <article
                  key={m.id}
                  className="sa-msg"
                  tabIndex={-1}
                  data-message={m.id}
                  // On the team's side: on the other it reads as the customer's words.
                  data-author={m.automation ? 'agent' : m.authorType}
                  data-automated={m.automation ? '' : undefined}
                  data-held={m.deliverAt ? '' : undefined}
                  data-internal={note}>
                  {m.automation ? (
                    <span className="sa-avatar">
                      <Svg d={paths.bolt} />
                    </span>
                  ) : (
                    <Avatar name={name} agent={m.authorType === 'agent'} />
                  )}
                  {m.deliverAt ? (
                    <ScheduledReply
                      name={name}
                      at={m.deliverAt}
                      together={
                        m.timeChosen
                          ? 1
                          : queued.filter(
                              o => (o.deliverAt ?? '') <= (m.deliverAt ?? '')
                            ).length
                      }
                      crossed={m.id === crossed?.id}
                      mine={m.agentId === me.agent.id}
                      text={editing?.id === m.id ? editing.text : null}
                      body={m.body}
                      bubble={bubble}
                      files={listed}
                      busy={changingHeld}
                      onSend={() => void sendHeld(m.id)}
                      onTime={() =>
                        setTiming({ id: m.id, at: m.deliverAt ?? '' })
                      }
                      onDelete={() => void deleteHeld(m.id)}
                      onEdit={text =>
                        setEditing(text === null ? null : { id: m.id, text })
                      }
                      onSave={() => void saveHeld()}
                    />
                  ) : (
                    <div>
                      <header>
                        <strong>
                          {m.automation ? t('thread.automated') : name}
                        </strong>
                        {m.automation && ` · ${m.automation}`}
                        {m.authorType === 'contact' &&
                          m.verified === false &&
                          ` · ${t('admin.unverified')}`}
                        {note && ` · ${t('admin.note')}`}{' '}
                        <span className="sa-nowrap">
                          · {relativeTime(m.createdAt, locale)}
                        </span>
                      </header>
                      {bubble}
                      {listed}
                    </div>
                  )}
                </article>
              );
            })}
            {c.customerTyping && (
              <p className="sa-event" role="status">
                {t('admin.customerTyping')}
              </p>
            )}
          </div>
        </div>

        {showSuggestion && (
          <div className="sa-suggest">
            <Svg d={paths.sparkle} />
            <span className="sa-grow">
              <span>
                <strong>{t('admin.suggested')}:</strong>{' '}
                {suggestionChanges.join(' · ')}
              </span>
              {suggestion.summary && (
                <span className="sa-fine sa-clamp">{suggestion.summary}</span>
              )}
              {suggestion.duplicates && suggestion.duplicates.length > 0 && (
                <span className="sa-fine">
                  {' '}
                  {t('admin.duplicates')}:{' '}
                  {suggestion.duplicates.map(d => (
                    <a
                      key={d.conversationId}
                      href={href({ conversation: d.conversationId })}
                      title={d.reason}
                      onClick={e => {
                        e.preventDefault();
                        navigate({ conversation: d.conversationId });
                      }}>
                      {d.reference}{' '}
                    </a>
                  ))}
                </span>
              )}
            </span>
            {!readOnly && (
              <>
                <button
                  type="button"
                  className="sa-btn"
                  onClick={async () => {
                    await api(`agent/conversations/${id}/suggestion`, {
                      body: { action: 'accept' },
                    });
                    await detail.refresh();
                  }}>
                  {t('admin.accept')}
                </button>
                <button
                  type="button"
                  className="sa-btn sa-ghost sa-quiet"
                  aria-label={t('admin.dismiss')}
                  onClick={async () => {
                    await api(`agent/conversations/${id}/suggestion`, {
                      body: { action: 'dismiss' },
                    });
                    await detail.refresh();
                  }}>
                  <Svg d={paths.x} />
                </button>
              </>
            )}
          </div>
        )}

        {!readOnly && (
          <form
            className="sa-composer"
            data-internal={internal}
            onPasteCapture={e => {
              const pasted = canAttach ? pastedFiles(e.clipboardData) : [];
              if (pasted.length === 0) return;
              e.preventDefault();
              e.stopPropagation();
              attach(pasted);
            }}
            onSubmit={e => {
              e.preventDefault();
              void send(false);
            }}>
            <fieldset className="sa-seg">
              <button
                type="button"
                aria-pressed={!internal}
                aria-keyshortcuts={keysOn ? 'R' : undefined}
                onClick={() => setInternal(false)}>
                {t('admin.reply')}
              </button>
              <button
                type="button"
                aria-pressed={internal}
                aria-keyshortcuts={keysOn ? 'N' : undefined}
                onClick={() => setInternal(true)}>
                {t('admin.note')}
              </button>
            </fieldset>
            {/* Mounted while empty, so screen readers announce the warning when it appears. */}
            <p className="sa-viewing-warning" role="status">
              {data.viewers.length > 0 && t('admin.viewingWarning')}
            </p>
            {noReaders && !internal && (
              <p className="sa-viewing-warning">{t('admin.noReaders')}</p>
            )}
            <RichEditor
              ref={composer}
              className="rt-composer"
              t={t}
              label={internal ? t('admin.note') : t('admin.reply')}
              placeholder={
                internal
                  ? t('admin.noteHint')
                  : me.features.canned
                    ? t('admin.slashHint')
                    : undefined
              }
              value={body}
              onChange={next => {
                setBody(() => next);
                setSlashIndex(0);
                if (!internal && next.trim()) typing();
              }}
              onKeyDown={e => {
                if (picks.length > 0) {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const step = e.key === 'ArrowDown' ? 1 : -1;
                    setSlashIndex(
                      i => (i + step + picks.length) % picks.length
                    );
                    return;
                  }
                  if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
                    const canned = slashMatches[slashIndex];
                    const agent = atMatches[slashIndex];
                    if (canned) insert(fill(canned.body));
                    else if (agent) mention(agent);
                    if (canned || agent) {
                      e.preventDefault();
                      return;
                    }
                  }
                }
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void send(e.shiftKey);
                }
              }}
            />
            {slashMatches.length > 0 && (
              <div
                className="sa-slash"
                role="listbox"
                aria-label={t('admin.insertCanned')}>
                {slashMatches.map((r, index) => (
                  <button
                    key={r.id}
                    type="button"
                    role="option"
                    aria-selected={index === slashIndex}
                    onMouseDown={e => {
                      e.preventDefault();
                      insert(fill(r.body));
                    }}>
                    <strong>{r.title}</strong>
                    {r.locale && (
                      <span className="sa-pill">{r.locale.toUpperCase()}</span>
                    )}
                    <span className="sa-fine">{plainText(r.body)}</span>
                  </button>
                ))}
              </div>
            )}
            {slashMatches.length === 0 && atMatches.length > 0 && (
              <div
                className="sa-slash"
                role="listbox"
                aria-label={t('admin.mentionAgent')}>
                {atMatches.map((a, index) => (
                  <button
                    key={a.id}
                    type="button"
                    role="option"
                    aria-selected={index === slashIndex}
                    onMouseDown={e => {
                      e.preventDefault();
                      mention(a);
                    }}>
                    <strong>{a.label}</strong>
                  </button>
                ))}
              </div>
            )}
            {staged.length > 0 && (
              <ul className="sa-staged">
                {staged.map(file => (
                  <li key={file.key} aria-busy={!file.id}>
                    {file.url && <img src={file.url} alt="" />}
                    <span>{file.name}</span>
                    <button
                      type="button"
                      className="sa-btn sa-ghost sa-quiet"
                      aria-label={`${t('form.remove')}: ${file.name}`}
                      onClick={() => unstage([file])}>
                      <Svg d={paths.x} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {(error || files.failed) && (
              <p className="sa-error" role="alert">
                {t(
                  error === 'late'
                    ? 'admin.scheduledEditLate'
                    : error === 'resolve'
                      ? 'admin.sentNotResolved'
                      : error
                        ? 'admin.error'
                        : 'form.attachFailed'
                )}
              </p>
            )}
            {/* Mounted while empty, so it is announced as it comes and goes. */}
            <p id={holdId} className="sa-hold" role="status">
              {later && (
                <>
                  <Svg d={paths.clock} />
                  <span>
                    {t(
                      queued.length > 0
                        ? 'admin.holdHintNext'
                        : 'admin.holdHint',
                      { date: formatDelivery(later, locale) }
                    )}
                  </span>
                </>
              )}
            </p>
            <div className="sa-composer-foot">
              {canAttach && (
                <>
                  <button
                    type="button"
                    className="sa-btn sa-ghost"
                    onClick={() => picker.current?.click()}>
                    <Svg d={paths.clip} />
                    <span className="sa-label">{t('form.attach')}</span>
                  </button>
                  <input
                    ref={picker}
                    type="file"
                    accept={ATTACHABLE}
                    multiple
                    hidden
                    onChange={e => {
                      attach(e.target.files ?? []);
                      e.target.value = '';
                    }}
                  />
                </>
              )}
              {me.aiFeatures.draft && (
                <button
                  type="button"
                  className="sa-btn sa-ghost"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy('draft');
                    try {
                      const draft = await api<{ text: string }>(
                        `agent/conversations/${id}/draft`,
                        { body: {} }
                      );
                      setInternal(false);
                      insert(draft.text);
                    } catch {
                      setError('send');
                    } finally {
                      setBusy(null);
                    }
                  }}>
                  <Svg d={paths.sparkle} />
                  {busy === 'draft' ? t('admin.drafting') : t('admin.draft')}
                </button>
              )}
              {me.aiFeatures.rewrite &&
                body.trim() !== '' &&
                (['shorten', 'formal', 'translate'] as const).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    className="sa-btn sa-ghost"
                    disabled={busy !== null}
                    onClick={async () => {
                      setBusy('rewrite');
                      try {
                        const sent = body;
                        const rewritten = await api<{ text: string }>(
                          `agent/conversations/${id}/draft`,
                          { body: { mode, text: sent } }
                        );
                        // Typing in the meantime wins over the rewrite.
                        setBody(current =>
                          current === sent ? rewritten.text : current
                        );
                      } catch {
                        setError('send');
                      } finally {
                        setBusy(null);
                      }
                    }}>
                    {t(`admin.rewrite.${mode}`)}
                  </button>
                ))}
              {me.features.canned && (
                <CannedMenu
                  replies={replies}
                  onPick={text => insert(fill(text))}
                />
              )}
              <span className="sa-grow" />
              <span className="sa-kbd">
                <kbd>{isMac() ? '⌘' : 'Ctrl'} ↵</kbd>
              </span>
              <div className="sa-send">
                <button
                  type="submit"
                  className="sa-btn sa-primary"
                  title={isMac() ? '⌘ ↵' : 'Ctrl ↵'}
                  aria-describedby={later ? holdId : undefined}
                  disabled={busy !== null || !body.trim() || uploading}>
                  {busy === 'send'
                    ? t('admin.sending')
                    : t(later ? 'admin.sendLater' : 'admin.send')}
                </button>
                {/* Live while Send is not: resolving needs no reply. */}
                {(status !== 'resolved' || !internal) && (
                  <Menu
                    label={t('admin.sendOptions')}
                    className="sa-btn sa-primary sa-send-more"
                    button={<Svg d={paths.chevron} />}
                    above>
                    {close => (
                      <>
                        {!internal && status !== 'resolved' && (
                          <button
                            type="button"
                            className="sa-btn sa-ghost"
                            aria-keyshortcuts={
                              isMac()
                                ? 'Meta+Shift+Enter'
                                : 'Control+Shift+Enter'
                            }
                            aria-describedby={later ? holdId : undefined}
                            disabled={
                              busy !== null || !body.trim() || uploading
                            }
                            onClick={() => {
                              close();
                              void send(true);
                            }}>
                            {t(
                              later
                                ? 'admin.sendLaterResolve'
                                : 'admin.sendResolve'
                            )}
                            <span
                              className="sa-kbd sa-menu-key"
                              aria-hidden="true">
                              <kbd>{isMac() ? '⌘ ⇧ ↵' : 'Ctrl ⇧ ↵'}</kbd>
                            </span>
                          </button>
                        )}
                        {!internal && (
                          <button
                            type="button"
                            className="sa-btn sa-ghost"
                            aria-haspopup="dialog"
                            disabled={
                              busy !== null || !body.trim() || uploading
                            }
                            onClick={() => {
                              close();
                              setTiming('new');
                            }}>
                            {t('admin.scheduleSend')}
                          </button>
                        )}
                        {status !== 'resolved' && (
                          <button
                            type="button"
                            className="sa-btn sa-ghost"
                            aria-keyshortcuts={keysOn ? 'E' : undefined}
                            disabled={busy !== null}
                            onClick={() => {
                              close();
                              resolve();
                            }}>
                            {t('admin.resolveOnly')}
                            {keysOn && (
                              <span
                                className="sa-kbd sa-menu-key"
                                aria-hidden="true">
                                <kbd>e</kbd>
                              </span>
                            )}
                          </button>
                        )}
                      </>
                    )}
                  </Menu>
                )}
              </div>
            </div>
          </form>
        )}
      </div>

      <aside id={asideId} aria-label={t('admin.showDetails')} hidden={!aside}>
        <section className="sa-section" aria-label={t('admin.contact')}>
          {data.contact && (
            <div className="sa-who">
              <Avatar name={data.contact.name ?? data.contact.email} />
              <div>
                <a
                  href={href({ contact: data.contact.id })}
                  onClick={e => {
                    e.preventDefault();
                    navigate({ contact: data.contact?.id ?? '' });
                  }}>
                  <strong>{data.contact.name ?? data.contact.email}</strong>
                </a>{' '}
                {removedContact && (
                  <span className="sa-pill" data-tone="muted">
                    {t('admin.removed')}
                  </span>
                )}{' '}
                <OthersLink people={data.people} onOpen={showPeople} />
                <div className="sa-fine">
                  {data.contact.email} ·{' '}
                  {data.contact.verified
                    ? t('admin.verified')
                    : t('admin.unverified')}
                </div>
              </div>
            </div>
          )}
          {(data.contact?.tags ?? [])
            .filter(tag => me.segments?.[tag])
            .map(tag => (
              <span
                key={tag}
                className="sa-pill"
                style={{ justifySelf: 'start' }}
                title={translated(me.segments[tag]?.label, locale)}>
                {translated(me.segments[tag]?.badge, locale)}
              </span>
            ))}
          <HostLinks links={data.links} locale={locale} />
        </section>

        <Section name="properties" title={t('admin.properties')}>
          {readOnly ? (
            <dl className="sa-props" aria-label={t('admin.properties')}>
              {(
                [
                  [
                    t('admin.assignee'),
                    c.assigneeId
                      ? agentLabel(c.assigneeId)
                      : t('admin.unassigned'),
                  ],
                  [t('admin.status'), t(`agentStatus.${status}`)],
                  ...(c.snoozedUntil
                    ? [
                        [
                          t('admin.snooze'),
                          formatSnooze(c.snoozedUntil, locale),
                        ],
                      ]
                    : []),
                  [t('admin.priority'), priorityName(c.priority)],
                  ...(me.tiers.length > 0
                    ? [[t('admin.tier'), c.tier ?? t('admin.noTier')]]
                    : []),
                  [t('admin.type'), t(`agentType.${c.type}`)],
                  [t('admin.inboxLabel'), inboxName(c.inbox)],
                  [t('admin.channel'), t(`channel.${c.channel}`)],
                ] as [string, string][]
              ).map(([label, value]) => (
                <Property key={label} label={label}>
                  <span className="sa-fine">{value}</span>
                </Property>
              ))}
            </dl>
          ) : (
            <fieldset className="sa-props" aria-label={t('admin.properties')}>
              <Property label={t('admin.assignee')}>
                <Select
                  labelled
                  label={t('admin.assignee')}
                  value={c.assigneeId ?? ''}
                  options={['', ...(agents.data?.agents.map(a => a.id) ?? [])]}
                  render={id => {
                    const agent = agents.data?.agents.find(a => a.id === id);
                    return agent
                      ? (agent.name ?? agent.email ?? id)
                      : t('admin.unassigned');
                  }}
                  onChange={v => patch({ assigneeId: v || null })}
                />
              </Property>
              <Property label={t('admin.status')}>
                <Select
                  labelled
                  label={t('admin.status')}
                  value={status}
                  options={me.statuses}
                  render={s => t(`agentStatus.${s}`)}
                  onChange={v => patch({ status: v })}
                />
              </Property>
              {status !== c.status && (
                <p className="sa-fine">{t('admin.statusScheduled')}</p>
              )}
              <Property label={t('admin.priority')}>
                <Select
                  labelled
                  label={t('admin.priority')}
                  value={c.priority}
                  options={me.priorities}
                  render={priorityName}
                  onChange={v => patch({ priority: v })}
                />
              </Property>
              {me.tiers.length > 0 && (
                <Property label={t('admin.tier')}>
                  <Select
                    labelled
                    label={t('admin.tier')}
                    value={c.tier ?? ''}
                    options={['', ...me.tiers]}
                    render={v => v || t('admin.noTier')}
                    onChange={v => patch({ tier: v || null })}
                  />
                </Property>
              )}
              <Property label={t('admin.type')}>
                <Select
                  labelled
                  label={t('admin.type')}
                  value={c.type}
                  options={me.types}
                  render={v => t(`agentType.${v}`)}
                  onChange={v => patch({ type: v })}
                />
              </Property>
              <Property label={t('admin.inboxLabel')}>
                <Select
                  labelled
                  label={t('admin.inboxLabel')}
                  value={c.inbox}
                  options={me.inboxes}
                  render={inboxName}
                  onChange={v => patch({ inbox: v })}
                />
              </Property>
              <Property label={t('admin.channel')}>
                <span className="sa-fine">{t(`channel.${c.channel}`)}</span>
              </Property>
            </fieldset>
          )}
          {c.status !== 'resolved' && (
            <>
              {c.respondBy && !c.firstRespondedAt && (
                <Property label={t('admin.respondBy')}>
                  {due(c.respondBy)}
                </Property>
              )}
              {c.replyBy && (
                <Property label={t('admin.replyBy')}>{due(c.replyBy)}</Property>
              )}
              {c.resolveBy && (
                <Property label={t('admin.resolveBy')}>
                  {due(c.resolveBy, c.slaPausedAt !== null)}
                </Property>
              )}
              {c.slaPausedAt && (c.respondBy || c.replyBy || c.resolveBy) && (
                <p className="sa-fine">{t('admin.slaPaused')}</p>
              )}
            </>
          )}
          {c.rating && (
            <Property label={t('admin.rating')}>
              <RatingChip
                t={t}
                rating={c.rating}
                score={c.ratingScore}
                comment={c.ratingComment}
              />
            </Property>
          )}
          <Property label={t('admin.tags')}>
            <TagsEditor
              value={c.tags}
              readOnly={readOnly}
              onSave={tags => patch({ tags })}
            />
          </Property>
        </Section>

        <Section name="company" title={t('admin.company')}>
          {data.company ? (
            <a
              href={href({ company: data.company.id })}
              onClick={e => {
                e.preventDefault();
                navigate({ company: data.company?.id ?? '' });
              }}>
              <strong>{data.company.name}</strong>
            </a>
          ) : (
            <>
              <span className="sa-muted">{t('admin.company.none')}</span>
              {readOnly ? null : data.suggestedCompany ? (
                <button
                  type="button"
                  className="sa-btn"
                  onClick={async () => {
                    if (!data.contact || !data.suggestedCompany) return;
                    await api(`agent/contacts/${data.contact.id}`, {
                      method: 'PATCH',
                      body: { companyId: data.suggestedCompany.id },
                    });
                    await patch({ companyId: data.suggestedCompany.id });
                  }}>
                  {t('admin.assignCompany')}: {data.suggestedCompany.name}
                </button>
              ) : domain && !FREE_MAIL.test(domain) && data.contact ? (
                <button
                  type="button"
                  className="sa-btn"
                  title={t('admin.createCompanyFrom', { domain })}
                  onClick={async () => {
                    if (!data.contact) return;
                    const created = await api<{ company: { id: string } }>(
                      'agent/companies',
                      { body: { name: domain, domain } }
                    );
                    await api(`agent/contacts/${data.contact.id}`, {
                      method: 'PATCH',
                      body: { companyId: created.company.id },
                    });
                    await patch({ companyId: created.company.id });
                  }}>
                  <Svg d={paths.plus} />
                  {t('admin.createCompanyFrom', { domain })}
                </button>
              ) : null}
            </>
          )}
          {Object.keys(data.customerContext).length > 0 && (
            <dl className="sa-kv">
              {Object.entries(data.customerContext).map(([k, v]) => (
                <Pair key={k} label={humanizeKey(k)} value={v} />
              ))}
            </dl>
          )}
          {c.type === 'lead' &&
            data.contact &&
            me.features.deals &&
            !readOnly && (
              <button
                type="button"
                className="sa-btn"
                onClick={async () => {
                  await api('agent/deals', {
                    body: {
                      title: c.subject ?? data.contact?.name ?? c.reference,
                      contactId: data.contact?.id,
                      companyId: data.company?.id ?? c.companyId ?? undefined,
                    },
                  });
                  announce(t('admin.saved'));
                }}>
                <Svg d={paths.plus} />
                {t('admin.createDeal')}
              </button>
            )}
        </Section>

        {Object.keys(context).length > 0 && (
          <Section name="context" title={t('admin.capturedContext')}>
            <dl className="sa-kv">
              {context.url && (
                <Pair
                  label={t('context.url')}
                  value={<Link url={context.url} />}
                />
              )}
              {context.title && (
                <Pair label={t('context.title')} value={context.title} />
              )}
              {context.userAgent && (
                <Pair
                  label={t('context.userAgent')}
                  value={browserLabel(context.userAgent)}
                />
              )}
              {context.viewport && (
                <Pair label={t('context.viewport')} value={context.viewport} />
              )}
              {context.locale && (
                <Pair
                  label={t('context.locale')}
                  value={languageName(context.locale, locale)}
                />
              )}
              {context.appVersion && (
                <Pair
                  label={t('context.appVersion')}
                  value={context.appVersion}
                />
              )}
              {context.landingPage && context.landingPage !== context.url && (
                <Pair
                  label={humanizeKey('landingPage')}
                  value={<Link url={context.landingPage} />}
                />
              )}
              {context.referrer && (
                <Pair
                  label={humanizeKey('referrer')}
                  value={<Link url={context.referrer} />}
                />
              )}
              {[
                // jsonb reorders keys; keep the conventional UTM order.
                ...Object.entries(context.utm ?? {}).sort(
                  ([a], [b]) => UTM_ORDER.indexOf(a) - UTM_ORDER.indexOf(b)
                ),
                // The segment already shows as a badge on the contact.
                ...Object.entries(context.host ?? {}).filter(
                  ([k]) => k !== 'segment'
                ),
              ].map(([k, v]) => (
                <Pair key={k} label={humanizeKey(k)} value={v} />
              ))}
            </dl>
            {context.userAgent && (
              <details className="sa-details">
                <summary>{t('admin.rawUserAgent')}</summary>
                <pre>{context.userAgent}</pre>
              </details>
            )}
            {context.errors && context.errors.length > 0 && (
              <details className="sa-details">
                <summary>
                  {context.errors.length === 1
                    ? t('admin.errorsOne')
                    : t('admin.errorsCount', {
                        count: String(context.errors.length),
                      })}
                </summary>
                <CodeBlock text={context.errors.join('\n')} t={t} />
              </details>
            )}
          </Section>
        )}

        {data.attachments.length > 0 && (
          <Section name="attachments" title={t('admin.attachments')}>
            {data.attachments.map(a => (
              <a
                key={a.id}
                href={`${apiBase}/agent/conversations/${id}/attachments/${a.id}/`}
                target="_blank"
                rel="noreferrer">
                {a.filename}
              </a>
            ))}
          </Section>
        )}

        <People
          ref={peopleSection}
          conversationId={id}
          inbox={c.inbox}
          people={data.people}
          sharedWith={
            c.sharedWithCompany && data.company ? data.company.name : null
          }
          refresh={detail.refresh}
          announce={announce}
        />
      </aside>
      <MergeDialog
        open={merging}
        onClose={() => setMerging(false)}
        onMerged={detail.refresh}
        conversationId={id}
        reference={c.reference}
        people={data.people}
        duplicates={c.aiSuggestion?.duplicates ?? []}
      />
      {detail.error && <StaleNotice t={t} />}
      {confirm.node}
      <ScheduleDialog
        open={timing !== null}
        title={t(
          timing === null || timing === 'new'
            ? 'admin.scheduleTitle'
            : 'admin.changeTime'
        )}
        current={timing === null || timing === 'new' ? undefined : timing.at}
        soonest={c.nextReplyAt ?? null}
        deadline={
          c.replyBy
            ? { target: 'reply', at: c.replyBy }
            : c.respondBy && !c.firstRespondedAt
              ? { target: 'response', at: c.respondBy }
              : null
        }
        onPick={deliverAt => {
          setTiming(null);
          if (timing === 'new') void send(false, deliverAt);
          else if (timing) void retime(timing.id, deliverAt);
        }}
        onClose={() => setTiming(null)}
      />
    </div>
  );
}

/** The team's name for a conversation; the customer keeps seeing their own. */
function TitleEditor({
  value,
  fallback,
  readOnly = false,
  onSave,
}: {
  value: string;
  fallback: string;
  readOnly?: boolean;
  onSave: (title: string) => Promise<void>;
}) {
  const { t } = useAdmin();
  const [draft, setDraft] = useState<string | null>(null);
  if (readOnly) return <span>{value || fallback}</span>;
  if (draft === null) {
    return (
      <button
        type="button"
        className="sa-title-edit"
        title={value || fallback}
        aria-description={t('admin.rename')}
        onClick={() => setDraft(value)}>
        {value || fallback}
      </button>
    );
  }
  const commit = async () => {
    const next = draft.trim();
    setDraft(null);
    if (next && next !== value) await onSave(next);
  };
  return (
    <input
      className="sa-input sa-title-input"
      aria-label={t('admin.rename')}
      // biome-ignore lint/a11y/noAutofocus: opened by the click that asked to rename.
      autoFocus
      maxLength={200}
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={e => {
        // Saving happens once, on blur.
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          e.preventDefault();
          setDraft(null);
        }
      }}
    />
  );
}

function TagsEditor({
  value,
  readOnly = false,
  onSave,
}: {
  value: string[];
  readOnly?: boolean;
  onSave: (tags: string[]) => Promise<void>;
}) {
  const { api, t } = useAdmin();
  const listId = useId();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [failed, setFailed] = useState(false);
  const top = useResource(() => api<{ tags: string[] }>('agent/tags'), 'tags');
  const save = async (next: string[]) => {
    setFailed(false);
    try {
      await onSave(next);
    } catch {
      setFailed(true);
      return;
    }
    await top.refresh();
  };
  const add = async () => {
    const names = draft
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    setDraft('');
    const next = [...new Set([...value, ...names])];
    if (next.length > value.length) await save(next);
  };
  if (readOnly) {
    return (
      <fieldset className="sa-tags-edit" aria-label={t('admin.tags')}>
        {value.map(tag => (
          <span key={tag} className="sa-pill sa-tag">
            {tag}
          </span>
        ))}
      </fieldset>
    );
  }
  return (
    <fieldset className="sa-tags-edit" aria-label={t('admin.tags')}>
      {value.map(tag => (
        <span key={tag} className="sa-pill sa-tag sa-tag-chip">
          {tag}
          <button
            type="button"
            aria-label={t('admin.removeTag', { tag })}
            onClick={() => void save(value.filter(v => v !== tag))}>
            <Svg d={paths.x} />
          </button>
        </span>
      ))}
      {adding ? (
        <input
          className="sa-tag-new"
          aria-label={t('admin.addTag')}
          placeholder={t('admin.tag')}
          // biome-ignore lint/a11y/noAutofocus: opened by the click that asked to add a tag.
          autoFocus
          list={listId}
          maxLength={50}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onBlur={() => {
            setAdding(false);
            void add();
          }}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void add();
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setDraft('');
              setAdding(false);
            }
          }}
        />
      ) : (
        <button
          type="button"
          className="sa-tag-add"
          onClick={() => setAdding(true)}>
          <Svg d={paths.plus} />
          {t('admin.addTag')}
        </button>
      )}
      <datalist id={listId}>
        {(top.data?.tags ?? [])
          .filter(tag => !value.includes(tag))
          .map(tag => (
            <option key={tag} value={tag} />
          ))}
      </datalist>
      {failed && (
        <span className="sa-error" role="alert">
          {t('admin.error')}
        </span>
      )}
    </fieldset>
  );
}

type CannedReply = {
  id: string;
  title: string;
  body: string;
  locale: string | null;
};

function CannedMenu({
  replies,
  onPick,
}: {
  replies: CannedReply[];
  onPick: (body: string) => void;
}) {
  const { t, href, navigate } = useAdmin();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const matches = replies.filter(r =>
    `${r.title} ${r.body}`.toLowerCase().includes(query.toLowerCase())
  );

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const close = () => {
    setOpen(false);
    setQuery('');
    setIndex(0);
  };
  const pick = (reply: CannedReply) => {
    onPick(reply.body);
    close();
  };

  return (
    <div className="sa-canned" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="sa-btn sa-ghost"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t('admin.slashHint')}
        onClick={() => (open ? close() : setOpen(true))}>
        <Svg d={paths.text} />
        <span className="sa-label">{t('admin.cannedReplies')}</span>
      </button>
      {open && (
        <div className="sa-canned-pop">
          {replies.length > 0 && (
            <input
              className="sa-input"
              // biome-ignore lint/a11y/noAutofocus: the menu opens for typing.
              autoFocus
              aria-label={t('admin.search')}
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={
                matches[index] ? `${listId}-${index}` : undefined
              }
              placeholder={t('admin.searchCanned')}
              value={query}
              onChange={e => {
                setQuery(e.target.value);
                setIndex(0);
              }}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  close();
                  trigger.current?.focus();
                } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const step = e.key === 'ArrowDown' ? 1 : -1;
                  setIndex(
                    i =>
                      (i + step + matches.length) % Math.max(matches.length, 1)
                  );
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const picked = matches[index];
                  if (picked) pick(picked);
                }
              }}
            />
          )}
          <div
            id={listId}
            className="sa-slash"
            role="listbox"
            aria-label={t('admin.cannedReplies')}>
            {matches.map((r, i) => (
              <button
                key={r.id}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={i === index}
                onMouseEnter={() => setIndex(i)}
                onClick={() => pick(r)}>
                <strong>{r.title}</strong>
                {r.locale && (
                  <span className="sa-pill">{r.locale.toUpperCase()}</span>
                )}
                <span className="sa-fine">{r.body}</span>
              </button>
            ))}
            {matches.length === 0 && (
              <p className="sa-fine sa-canned-empty">
                {replies.length === 0
                  ? t('admin.noCanned')
                  : t('admin.noCannedMatch')}
              </p>
            )}
          </div>
          <a
            className="sa-canned-foot"
            href={href({ view: 'canned' })}
            onClick={e => {
              e.preventDefault();
              navigate({ view: 'canned' });
            }}>
            {t('admin.manageCanned')}
          </a>
        </div>
      )}
    </div>
  );
}

function Pair({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}

function languageName(code: string, locale: string) {
  try {
    return (
      new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code
    );
  } catch {
    return code;
  }
}

const UTM_ORDER = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
];

/** Customer-supplied URLs link only when they are http(s). */
function Link({ url }: { url: string }) {
  // The query is mostly UTM parameters, which the panel lists on their own rows.
  return /^https?:\/\//i.test(url) ? (
    <a href={url} target="_blank" rel="noreferrer noopener" title={url}>
      {url.replace(/^https?:\/\//i, '').replace(/[?#].*$/, '')}
    </a>
  ) : (
    url
  );
}
