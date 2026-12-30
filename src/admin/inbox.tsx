import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { type ApiError, useResource } from '../ui/api';
import { openCutoff } from '../ui/hours';
import { duration, nextWorkday, relativeTime } from '../ui/i18n';
import { TYPE_ICONS } from '../ui/icons';
import { RichEditor } from '../ui/rich-editor';
import { HELPDESK_CHANGED, type Route, useAdmin } from './context';
import { ConversationView } from './conversation';
import { NewConversationDialog } from './new-conversation';
import { NotificationBell } from './notifications';
import { answeredUntil, meets, ScheduledPill, shownStatus } from './scheduled';
import { formatDelivery, formatSnooze, localInput } from './snooze';
import {
  Avatar,
  Dialog,
  DueChip,
  Empty,
  LoadError,
  Menu,
  paths,
  RatingChip,
  Select,
  Skeleton,
  Svg,
  setQueueOn,
  setSidebarOn,
  TOAST_LONG,
  useKeysOn,
  useNarrow,
  useQueueOn,
  useShortcuts,
  useSidebarOn,
  useToast,
  type Viewer,
  ViewerStack,
} from './ui';
import { SavedViews } from './views';

export type ConversationRow = {
  id: string;
  reference: string;
  subject: string | null;
  type: string;
  status: string;
  priority: string;
  inbox: string;
  waitingSince: string | null;
  lastMessageAt: string;
  assigneeId: string | null;
  tags: string[];
  tier?: string | null;
  channel?: string;
  slaDueAt?: string | null;
  unread?: boolean;
  snoozedUntil?: string | null;
  /** When the next scheduled reply arrives, and the status the last one brings. */
  heldUntil?: string | null;
  heldStatus?: string | null;
  /** When a reply written now would arrive; null for at once. */
  nextReplyAt?: string | null;
  rating?: 'good' | 'bad' | null;
  ratingScore?: number | null;
  preview?: string | null;
  contact?: { id: string; name: string | null; email: string | null };
  viewers?: Viewer[];
};

/** Hours waited before amber and red; open hours only, in an inbox with `hours`. */
const SOON_HOURS = 6;
const LATE_HOURS = 24;

/** Below this the views and inboxes are a menu on the list's title. */
const SIDEBAR_FROM = 1160;
/** Below this a conversation's details cover the thread instead of standing beside it. */
const DETAILS_FROM = 680;

/** What an entry of the sidebar sets; `status` only for those in `APART`. */
const SCOPE = ['assignee', 'inbox', 'priority'] as const;

/** Statuses the inbox lists on their own, beside its open conversations. */
const APART = ['snoozed', 'scheduled'];

type Entry = {
  key: string;
  label: string;
  icon: string;
  count: number | null | undefined;
  filters: Record<string, string>;
};

/** The inbox: views and inboxes, the list, and the open conversation, side by side where they fit. */
export function Inbox() {
  const {
    api,
    t,
    me,
    route,
    navigate,
    inboxName,
    nav,
    readOnly,
    openShortcuts,
    setQueue,
  } = useAdmin();
  const queueOn = useQueueOn();
  const keysOn = useKeysOn();
  const [query, setQuery] = useState(route.q ?? '');
  const [tag, setTag] = useState(route.tag ?? '');
  const tagListId = useId();
  const tagInputId = useId();
  const moreId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const toast = useToast();
  const panes = usePanesTop();
  const threadPane = useRef<HTMLDivElement>(null);
  const noSidebar = useNarrow(panes, SIDEBAR_FROM);
  const narrowThread = useNarrow(threadPane, DETAILS_FROM);
  const sidebar = useSidebarOn() && !noSidebar;
  const filters = {
    inbox: route.inbox ?? '',
    status: route.status ?? 'open',
    assignee: route.assignee ?? '',
    q: route.q ?? '',
    tag: route.tag ?? '',
    sort: route.sort ?? '',
    priority: route.priority ?? '',
    days: route.days ?? '',
    tier: route.tier ?? '',
    channel: route.channel ?? '',
  };
  const params = new URLSearchParams(
    Object.entries(filters).filter(([, v]) => v !== '' && v !== 'any')
  ).toString();
  const list = useResource(
    () =>
      api<{
        conversations: ConversationRow[];
        counts?: Record<'all' | 'mine' | 'unassigned', number>;
      }>(`agent/conversations?${params}`),
    params,
    me.realtime ? 60_000 : 10_000
  );
  const topTags = useResource(
    () => api<{ tags: string[] }>('agent/tags'),
    'tags'
  );
  const agents = useResource(
    () =>
      api<{
        agents: { id: string; name: string | null; email: string | null }[];
      }>('agent/agents'),
    'agents'
  );
  // A filter changes the list beside an open conversation, not the conversation.
  const thread: Route = route.conversation
    ? { conversation: route.conversation }
    : {};
  const set = (key: string, value: string) =>
    navigate({ ...filters, [key]: value, ...thread });
  useEffect(() => setTag(route.tag ?? ''), [route.tag]);
  useEffect(() => setQuery(route.q ?? ''), [route.q]);
  useEffect(() => {
    const refresh = () => void list.refresh();
    window.addEventListener(HELPDESK_CHANGED, refresh);
    return () => window.removeEventListener(HELPDESK_CHANGED, refresh);
  }, [list.refresh]);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    const listed = new Set(list.data?.conversations.map(c => c.id));
    setSelected(ids =>
      ids.every(id => listed.has(id)) ? ids : ids.filter(id => listed.has(id))
    );
  }, [list.data]);
  const rows = list.data?.conversations ?? [];
  useEffect(() => {
    const next = rows.map(r => ({
      id: r.id,
      viewed: Boolean(r.viewers?.length),
    }));
    const key = (entries: typeof next) =>
      entries.map(e => `${e.id}${e.viewed ? '*' : ''}`).join(' ');
    // Polling hands over new rows every time; only a changed order is news.
    setQueue(current => (key(current) === key(next) ? current : next));
  });
  const visibleSelected = selected.filter(id => rows.some(r => r.id === id));
  const allSelected = rows.length > 0 && visibleSelected.length === rows.length;
  // The list stops at a limit, so its length is not the number that match.
  const found =
    { '': 'all' as const, me: 'mine' as const, none: 'unassigned' as const }[
      filters.assignee
    ] ?? null;
  const total = (found && list.data?.counts?.[found]) ?? rows.length;
  const narrowed = Object.entries(filters).some(
    ([k, v]) => v && k !== 'status' && k !== 'sort'
  );
  const filtered = filters.status !== 'open' || narrowed;
  const clear = () => {
    setQuery('');
    setTag('');
    navigate(thread);
  };

  return (
    <SavedViews filters={filters}>
      {({ views, active: view, counts, actions }) => {
        const apart = APART.find(s => s === filters.status);
        const holds = me.minResponse || Boolean(counts?.scheduled);
        const shown = (entry: Entry) =>
          !view &&
          apart === entry.filters.status &&
          SCOPE.every(k => filters[k] === (entry.filters[k] ?? ''));
        const main: Entry[] = [
          {
            key: 'all',
            label: t('admin.all'),
            icon: paths.chats,
            count: counts?.all,
            filters: {},
          },
          {
            key: 'mine',
            label: t('admin.mine'),
            icon: paths.mine,
            count: counts?.mine,
            filters: { assignee: 'me' },
          },
          {
            key: 'unassigned',
            label: t('admin.unassigned'),
            icon: paths.unassigned,
            count: counts?.unassigned,
            filters: { assignee: 'none' },
          },
          {
            key: 'high',
            label: t('admin.high'),
            icon: paths.high,
            count: counts?.high,
            filters: { priority: 'high' },
          },
          {
            key: 'snoozed',
            label: t('admin.snoozed'),
            icon: paths.moon,
            count: counts?.snoozed,
            filters: { status: 'snoozed' },
          },
          ...(holds || apart === 'scheduled'
            ? [
                {
                  key: 'scheduled',
                  label: t('admin.scheduled'),
                  icon: paths.clock,
                  count: counts?.scheduled,
                  filters: { status: 'scheduled' },
                },
              ]
            : []),
        ];
        const inboxes: Entry[] =
          me.inboxes.length > 1
            ? me.inboxes.map(key => ({
                key,
                label: inboxName(key),
                icon: paths.inbox,
                count: counts?.inboxes[key],
                filters: { inbox: key },
              }))
            : [];
        const entry = [...main, ...inboxes].find(shown);
        const title = view?.name ?? entry?.label ?? t('admin.inbox');
        const go = (next: Record<string, string>) =>
          navigate({
            ...(filters.sort && { sort: filters.sort }),
            ...next,
            ...thread,
          });
        // What the title and the row under it do not already say.
        const moreActive = [
          ...(entry ? [] : [filters.inbox, filters.assignee, filters.priority]),
          filters.tag,
          filters.days,
          filters.tier,
          filters.channel,
        ].filter(Boolean).length;
        const sideNav = (done?: () => void) => (
          <nav className="sa-side-nav" aria-label={t('admin.sidebar')}>
            {(
              [
                ['', main],
                [t('admin.inboxes'), inboxes],
                [
                  t('admin.views'),
                  views.map(v => ({
                    key: v.id,
                    label: v.name,
                    icon: paths.view,
                    count: v.count,
                    // A view saved without an order has the default one, not the current.
                    filters: {
                      sort: '',
                      ...Object.fromEntries(new URLSearchParams(v.query)),
                    },
                  })),
                ],
              ] as [string, Entry[]][]
            )
              .filter(([, entries]) => entries.length > 0)
              .map(([heading, entries]) => (
                <Fragment key={heading}>
                  {heading && <h3 className="sa-eyebrow">{heading}</h3>}
                  {entries.map(e => (
                    <button
                      key={e.key}
                      type="button"
                      aria-current={
                        e === entry || e.key === view?.id ? 'true' : undefined
                      }
                      title={
                        views.find(v => v.id === e.key)?.shared
                          ? t('admin.sharedView')
                          : undefined
                      }
                      onClick={() => {
                        done?.();
                        go(e.filters);
                      }}>
                      <Svg d={e.icon} />
                      <span>{e.label}</span>
                      {typeof e.count === 'number' && (
                        <span className="sa-side-count num"> {e.count}</span>
                      )}
                    </button>
                  ))}
                </Fragment>
              ))}
          </nav>
        );

        return (
          <div
            ref={panes}
            className="sa-panes"
            data-open={route.conversation ? '' : undefined}>
            {sidebar && (
              <div className="sa-side">
                {sideNav()}
                <div className="sa-side-foot">
                  <label className="sa-toggle">
                    <input
                      type="checkbox"
                      checked={queueOn}
                      onChange={e => setQueueOn(e.target.checked)}
                    />
                    {t('admin.workQueue')}
                  </label>
                  <button
                    type="button"
                    className="sa-link"
                    onClick={openShortcuts}>
                    {t('admin.shortcuts')}
                  </button>
                  {!nav && <AwayControl />}
                </div>
              </div>
            )}
            <section className="sa-list-pane" aria-label={title}>
              <div className="sa-list-head">
                <div className="sa-list-title">
                  {!noSidebar && (
                    <button
                      type="button"
                      className="sa-btn sa-ghost sa-icon"
                      aria-label={t('admin.sidebar')}
                      title={t('admin.sidebar')}
                      aria-expanded={sidebar}
                      onClick={() => setSidebarOn(!sidebar)}>
                      <Svg d={paths.sidebar} />
                    </button>
                  )}
                  <h2 className={sidebar ? undefined : 'sa-sr-only'}>
                    {title}
                  </h2>
                  {!sidebar && (
                    <Menu
                      label={`${title}, ${t('admin.sidebar')}`}
                      className="sa-btn sa-ghost sa-title-menu"
                      popClass="sa-side-pop"
                      button={
                        <>
                          <span>{title}</span>
                          <Svg d={paths.chevron} />
                        </>
                      }>
                      {sideNav}
                    </Menu>
                  )}
                  {!nav && <NotificationBell />}
                  <button
                    type="button"
                    className="sa-btn sa-ghost sa-icon"
                    aria-label={
                      moreActive > 0
                        ? `${t('admin.filters')}, ${moreActive}`
                        : t('admin.filters')
                    }
                    title={t('admin.filters')}
                    aria-expanded={moreOpen}
                    aria-controls={moreId}
                    onClick={() => setMoreOpen(!moreOpen)}>
                    <Svg d={paths.filter} />
                    {moreActive > 0 && (
                      <span className="sa-count num">{moreActive}</span>
                    )}
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      className="sa-btn sa-ghost sa-icon"
                      aria-label={t('admin.newConversation')}
                      title={t('admin.newConversation')}
                      onClick={() => setStarting(true)}>
                      <Svg d={paths.plus} />
                    </button>
                  )}
                </div>
                <form
                  onSubmit={e => {
                    e.preventDefault();
                    set('q', query);
                  }}>
                  <input
                    type="search"
                    className="sa-input"
                    aria-label={t('admin.search')}
                    placeholder={t('admin.search')}
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                  />
                </form>
                <div id={moreId} className="sa-filters" hidden={!moreOpen}>
                  {filters.days && (
                    <div className="sa-filters-wide">
                      <button
                        type="button"
                        className="sa-btn sa-chip"
                        aria-pressed="true"
                        onClick={() => set('days', '')}>
                        {t('admin.lastDays', { count: filters.days })}
                        <Svg d={paths.x} />
                      </button>
                    </div>
                  )}
                  <label className="sa-field">
                    {t('admin.inboxLabel')}
                    <select
                      className="sa-select"
                      value={filters.inbox}
                      onChange={e => set('inbox', e.target.value)}>
                      <option value="">{t('admin.allInboxes')}</option>
                      {me.inboxes.map(i => (
                        <option key={i} value={i}>
                          {inboxName(i)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="sa-field">
                    {t('admin.assignee')}
                    <select
                      className="sa-select"
                      value={filters.assignee}
                      onChange={e => set('assignee', e.target.value)}>
                      <option value="">{t('admin.anyone')}</option>
                      <option value="me">{t('admin.mine')}</option>
                      <option value="none">{t('admin.unassigned')}</option>
                      {(agents.data?.agents ?? []).map(a => (
                        <option key={a.id} value={a.id}>
                          {a.name ?? a.email ?? a.id}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="sa-field">
                    {t('admin.priority')}
                    <select
                      className="sa-select"
                      value={filters.priority}
                      onChange={e => set('priority', e.target.value)}>
                      <option value="">{t('admin.all')}</option>
                      <option value="high">{t('admin.high')}</option>
                    </select>
                  </label>
                  <form
                    className="sa-field"
                    onSubmit={e => {
                      e.preventDefault();
                      set('tag', tag.trim().toLowerCase());
                    }}>
                    <label htmlFor={tagInputId}>{t('admin.tag')}</label>
                    <input
                      id={tagInputId}
                      type="search"
                      className="sa-input"
                      placeholder={t('admin.tagFilter')}
                      list={tagListId}
                      value={tag}
                      onChange={e => setTag(e.target.value)}
                    />
                    <datalist id={tagListId}>
                      {(topTags.data?.tags ?? []).map(name => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </form>
                  {me.tiers.length > 0 && (
                    <label className="sa-field">
                      {t('admin.tier')}
                      <select
                        className="sa-select"
                        value={filters.tier}
                        onChange={e => set('tier', e.target.value)}>
                        <option value="">{t('admin.allTiers')}</option>
                        {me.tiers.map(tier => (
                          <option key={tier} value={tier}>
                            {tier}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="sa-field">
                    {t('admin.channel')}
                    <select
                      className="sa-select"
                      value={filters.channel}
                      onChange={e => set('channel', e.target.value)}>
                      <option value="">{t('admin.allChannels')}</option>
                      {me.channels.map(channel => (
                        <option key={channel} value={channel}>
                          {t(`channel.${channel}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="sa-filters-wide sa-filters-foot">
                    {!sidebar && (
                      <>
                        <label className="sa-toggle">
                          <input
                            type="checkbox"
                            checked={queueOn}
                            onChange={e => setQueueOn(e.target.checked)}
                          />
                          {t('admin.workQueue')}
                        </label>
                        <button
                          type="button"
                          className="sa-link"
                          onClick={openShortcuts}>
                          {t('admin.shortcuts')}
                        </button>
                      </>
                    )}
                    {!nav && !sidebar && <AwayControl />}
                    <span className="sa-grow" />
                    {filtered && (
                      <button type="button" className="sa-link" onClick={clear}>
                        {t('admin.resetView')}
                      </button>
                    )}
                    {actions}
                  </div>
                </div>
                <div className="sa-list-sort">
                  {!readOnly && (
                    <span className="sa-check">
                      <input
                        type="checkbox"
                        aria-label={t('admin.selectAll')}
                        disabled={rows.length === 0}
                        checked={allSelected}
                        ref={el => {
                          if (el)
                            el.indeterminate =
                              !allSelected && visibleSelected.length > 0;
                        }}
                        onChange={() =>
                          setSelected(allSelected ? [] : rows.map(r => r.id))
                        }
                      />
                    </span>
                  )}
                  {list.data && <span className="num">{total}</span>}
                  <select
                    className="sa-select"
                    aria-label={t('admin.status')}
                    value={filters.status}
                    onChange={e => set('status', e.target.value)}>
                    <option value="any">{t('admin.all')}</option>
                    {me.statuses.map(s => (
                      <option key={s} value={s}>
                        {t(`agentStatus.${s}`)}
                      </option>
                    ))}
                    <option value="snoozed">{t('admin.snoozed')}</option>
                    {(holds || apart === 'scheduled') && (
                      <option value="scheduled">{t('admin.scheduled')}</option>
                    )}
                    <option value="rated-good">{t('admin.rated.good')}</option>
                    <option value="rated-bad">{t('admin.rated.bad')}</option>
                  </select>
                  <span className="sa-grow" />
                  <select
                    className="sa-select"
                    aria-label={t('admin.sort')}
                    value={filters.sort}
                    onChange={e => set('sort', e.target.value)}>
                    <option value="">{t('admin.sortWaiting')}</option>
                    <option value="priority">{t('admin.sortPriority')}</option>
                    {me.sla && (
                      <option value="sla">{t('admin.sortSla')}</option>
                    )}
                  </select>
                </div>
              </div>
              <p className="sa-sr-only" role="status">
                {visibleSelected.length > 0
                  ? t('admin.selected', {
                      count: String(visibleSelected.length),
                    })
                  : ''}
              </p>
              <div className="sa-list-scroll">
                {list.error && <LoadError t={t} onRetry={list.refresh} />}
                {!list.data && !list.error && (
                  <Skeleton kind="list" label={t('admin.loading')} />
                )}
                {list.data &&
                  rows.length === 0 &&
                  (entry?.key === 'scheduled' && !narrowed ? (
                    <Empty text={t('admin.emptyScheduled')} />
                  ) : (
                    <Empty
                      text={t(
                        filtered ? 'admin.emptyFiltered' : 'admin.emptyInbox'
                      )}
                      action={
                        filtered && (
                          <button
                            type="button"
                            className="sa-btn"
                            onClick={clear}>
                            {t('admin.clearFilters')}
                          </button>
                        )
                      }
                    />
                  ))}
                {rows.length > 0 && (
                  <ConversationList
                    rows={rows}
                    onTag={name => set('tag', name)}
                    onOpen={id => navigate({ ...route, conversation: id })}
                    selected={readOnly ? undefined : visibleSelected}
                    onSelect={setSelected}
                  />
                )}
              </div>
              {!readOnly && visibleSelected.length > 0 && (
                <BulkBar
                  rows={rows.filter(r => visibleSelected.includes(r.id))}
                  tags={topTags.data?.tags ?? []}
                  agents={agents.data?.agents ?? []}
                  onSelect={setSelected}
                />
              )}
            </section>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape bubbles up from the composer and the thread's controls. */}
            <div
              ref={threadPane}
              className="sa-thread-pane"
              onKeyDown={e => {
                if (
                  e.key !== 'Escape' ||
                  e.defaultPrevented ||
                  (e.target as Element).closest('dialog')
                )
                  return;
                const row = panes.current?.querySelector<HTMLElement>(
                  '.sa-list-pane [aria-current] a'
                );
                if (row?.checkVisibility?.() === false) return;
                row?.focus();
              }}>
              {route.conversation ? (
                <ConversationView
                  key={route.conversation}
                  id={route.conversation}
                  narrow={narrowThread}
                  announce={toast.show}
                />
              ) : (
                <div className="sa-none">
                  <Empty
                    text={t('admin.noneOpen')}
                    action={
                      keysOn &&
                      rows.length > 1 && (
                        <p className="sa-kbd">
                          <kbd>j</kbd> <kbd>k</kbd> {t('admin.move')} ·{' '}
                          <kbd>↵</kbd> {t('admin.open')} · <kbd>?</kbd>{' '}
                          {t('admin.allShortcuts')}
                        </p>
                      )
                    }
                  />
                </div>
              )}
            </div>
            {toast.node}
            <NewConversationDialog
              open={starting}
              onClose={() => setStarting(false)}
              onCreated={id => {
                setStarting(false);
                navigate({ ...route, conversation: id });
              }}
            />
          </div>
        );
      }}
    </SavedViews>
  );
}

/**
 * Where the panes start on the page, for their height: a host's header above
 * them would otherwise push the composer and Send below the window. Measured
 * before paint, so the panes never draw at the wrong height first.
 */
function usePanesTop() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const top = `${Math.round(el.getBoundingClientRect().top + window.scrollY)}px`;
      if (el.style.getPropertyValue('--sa-panes-top') !== top)
        el.style.setProperty('--sa-panes-top', top);
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(document.body);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  });
  return ref;
}

/** The most conversations the server changes in one bulk request. */
const BULK_LIMIT = 100;

/** Applies one change to every selected conversation, all or none; a text reaches those it can. */
function BulkBar({
  rows,
  tags,
  agents,
  onSelect,
}: {
  rows: ConversationRow[];
  tags: string[];
  agents: { id: string; name: string | null; email: string | null }[];
  onSelect: (ids: string[]) => void;
}) {
  const { api, t, me, priorityName } = useAdmin();
  const [error, setError] = useState<string | null>(null);
  const [tag, setTag] = useState('');
  const [writing, setWriting] = useState<'reply' | 'note' | null>(null);
  // Apart, so an unsent note never turns up in a reply to the customer.
  const [drafts, setDrafts] = useState({ reply: '', note: '' });
  const kind = writing ?? 'reply';
  const tagListId = useId();
  const toast = useToast();
  const tooMany = rows.length > BULK_LIMIT;
  const waiting = kind === 'reply' ? rows.filter(r => r.nextReplyAt).length : 0;
  const named = (ids: string[] = []) =>
    rows
      .filter(r => ids.includes(r.id))
      .map(r => r.reference)
      .join(', ');
  /** Whether everything went through. */
  const apply = async (change: {
    assigneeId?: string | null;
    status?: string;
    priority?: string;
    addTag?: string;
    reply?: string;
    note?: string;
  }) => {
    if (tooMany) return false;
    setError(null);
    try {
      const { failed, unchanged, held } = await api<{
        failed?: string[];
        unchanged?: string[];
        held?: string[];
      }>('agent/conversations/bulk', {
        body: { ids: rows.map(r => r.id), ...change },
      });
      if (failed) {
        setError(t('admin.bulkUnsent', { references: named(failed) }));
        onSelect(failed);
        return false;
      }
      // Their text is out, so the form closes: a second try would send it twice.
      if (unchanged)
        toast.show(
          t('admin.bulkUnchanged', { references: named(unchanged) }),
          TOAST_LONG
        );
      else if (held)
        toast.show(
          t('admin.bulkSent', {
            sent: String(rows.length - held.length),
            held: String(held.length),
          }),
          TOAST_LONG
        );
      else toast.show(t('admin.bulkDone'));
      return true;
    } catch (e) {
      const failure = e as ApiError;
      const references = named(failure.ids);
      setError(
        references
          ? t('admin.bulkFailedOn', { references })
          : failure.status === 400 && failure.message
            ? failure.message
            : t('admin.bulkError')
      );
      return false;
    }
  };

  return (
    <>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {tooMany && (
        <p className="sa-error" role="alert">
          {t('admin.bulkTooMany', { count: String(BULK_LIMIT) })}
        </p>
      )}
      {toast.node}
      <div
        className="sa-toolbar sa-bulk"
        role="toolbar"
        aria-label={t('admin.changeSelected')}>
        <span className="sa-count num" aria-hidden="true">
          {t('admin.selected', { count: String(rows.length) })}
        </span>
        <button
          type="button"
          className="sa-btn sa-ghost"
          onClick={() => onSelect([])}>
          {t('admin.clearSelection')}
        </button>
        <Select
          label={t('admin.assignee')}
          value=""
          placeholder
          options={['none', ...agents.map(a => a.id)]}
          render={id => {
            const agent = agents.find(a => a.id === id);
            return agent
              ? (agent.name ?? agent.email ?? id)
              : t('admin.unassigned');
          }}
          onChange={v => apply({ assigneeId: v === 'none' ? null : v })}
          disabled={tooMany}
        />
        <Select
          label={t('admin.status')}
          value=""
          placeholder
          options={me.statuses}
          render={s => t(`agentStatus.${s}`)}
          onChange={v => apply({ status: v })}
          disabled={tooMany}
        />
        <Select
          label={t('admin.priority')}
          value=""
          placeholder
          options={me.priorities}
          render={priorityName}
          onChange={v => apply({ priority: v })}
          disabled={tooMany}
        />
        <button
          type="button"
          className="sa-btn"
          disabled={tooMany}
          onClick={() => setWriting('reply')}>
          {t('admin.bulkReply')}
        </button>
        <button
          type="button"
          className="sa-btn"
          disabled={tooMany}
          onClick={() => setWriting('note')}>
          {t('admin.bulkNote')}
        </button>
        <Dialog
          open={writing !== null}
          title={t(writing === 'note' ? 'admin.bulkNote' : 'admin.bulkReply')}
          onClose={() => setWriting(null)}>
          <form
            onSubmit={async e => {
              e.preventDefault();
              const body = drafts[kind].trim();
              if (!body) return;
              setWriting(null);
              setDrafts(d => ({ ...d, [kind]: '' }));
              if (!(await apply({ [kind]: body }))) {
                setDrafts(d => ({ ...d, [kind]: d[kind] || body }));
              }
            }}>
            <h2>
              {t(writing === 'note' ? 'admin.bulkNote' : 'admin.bulkReply')}
            </h2>
            <p className="sa-muted">{t('admin.bulkReplyHint')}</p>
            <div className="sa-field">
              <span aria-hidden="true">
                {t(writing === 'note' ? 'admin.note' : 'admin.reply')}
              </span>
              <RichEditor
                className="rt-dialog"
                label={t(writing === 'note' ? 'admin.note' : 'admin.reply')}
                value={drafts[kind]}
                onChange={text => setDrafts(d => ({ ...d, [kind]: text }))}
                t={t}
              />
            </div>
            {waiting > 0 && (
              <p className="sa-hold">
                <Svg d={paths.clock} />
                <span>
                  {t('admin.bulkHeld', {
                    held: String(waiting),
                    count: String(rows.length),
                  })}
                </span>
              </p>
            )}
            <div className="sa-dialog-foot">
              <button
                type="button"
                className="sa-btn"
                onClick={() => setWriting(null)}>
                {t('admin.cancel')}
              </button>
              <button type="submit" className="sa-btn sa-primary">
                {t(waiting === rows.length ? 'admin.sendLater' : 'admin.send')}
              </button>
            </div>
          </form>
        </Dialog>
        <form
          onSubmit={e => {
            e.preventDefault();
            const name = tag.trim().toLowerCase();
            if (!name) return;
            setTag('');
            void apply({ addTag: name });
          }}>
          <input
            className="sa-input sa-tag-filter"
            aria-label={t('admin.addTag')}
            placeholder={t('admin.addTag')}
            list={tagListId}
            maxLength={50}
            disabled={tooMany}
            value={tag}
            onChange={e => setTag(e.target.value)}
          />
          <datalist id={tagListId}>
            {tags.map(name => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </form>
      </div>
    </>
  );
}

/** Nine the next weekday morning: the usual answer to "back when?". */
function nextMorning() {
  const next = nextWorkday(new Date());
  next.setHours(9, 0, 0, 0);
  return next;
}

/** Setting yourself away changes what the widget and receipts promise. */
export function AwayControl() {
  const { api, t, me, refreshMe, locale } = useAdmin();
  const [open, setOpen] = useState(false);
  const until = me.agent.awayUntil ? new Date(me.agent.awayUntil) : null;
  const save = async (awayUntil: string | null) => {
    await api('agent/me', { method: 'PATCH', body: { awayUntil } });
    await refreshMe();
    setOpen(false);
  };

  if (until && until.getTime() > Date.now()) {
    return (
      <button
        type="button"
        className="sa-btn sa-chip"
        aria-pressed="true"
        title={t('admin.awayEnd')}
        onClick={() => save(null)}>
        {t('admin.awayUntil', { date: formatSnooze(until, locale) })}
        <Svg d={paths.x} />
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="sa-btn sa-ghost"
        onClick={() => setOpen(true)}>
        {t('admin.setAway')}
      </button>
      <Dialog
        open={open}
        title={t('admin.setAway')}
        onClose={() => setOpen(false)}>
        <form
          onSubmit={e => {
            e.preventDefault();
            const back = String(new FormData(e.currentTarget).get('until'));
            // A datetime-local value reads as the agent's own time zone.
            void save(new Date(back).toISOString());
          }}>
          <h2>{t('admin.setAway')}</h2>
          <p className="sa-muted">{t('admin.awayHint')}</p>
          <label className="sa-field">
            {t('admin.awayBack')}
            <input
              className="sa-input"
              type="datetime-local"
              name="until"
              required
              min={localInput(new Date())}
              defaultValue={localInput(nextMorning())}
            />
          </label>
          <div className="sa-dialog-foot">
            <button
              type="button"
              className="sa-btn"
              onClick={() => setOpen(false)}>
              {t('admin.cancel')}
            </button>
            <button type="submit" className="sa-btn sa-primary">
              {t('admin.save')}
            </button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

/** How urgent a wait is, by the open hours of the conversation's inbox. */
function useWaitTone() {
  const { me } = useAdmin();
  const now = new Date();
  const cutoffsByInbox = new Map<string, [number, number]>();
  return (c: ConversationRow) => {
    let pair = cutoffsByInbox.get(c.inbox);
    if (!pair) {
      const hours = me.inboxHours[c.inbox];
      const before = (n: number) =>
        hours
          ? openCutoff(now, n, hours).getTime()
          : now.getTime() - n * 3_600_000;
      pair = [before(SOON_HOURS), before(LATE_HOURS)];
      cutoffsByInbox.set(c.inbox, pair);
    }
    const since = Date.parse(c.waitingSince as string);
    return since < pair[1] ? 'late' : since < pair[0] ? 'soon' : undefined;
  };
}

/** Until when it is snoozed or its reply waits, or how long the customer has waited. */
function Wait({
  c,
  toneOf,
  otherwise,
}: {
  c: ConversationRow;
  toneOf: (c: ConversationRow) => string | undefined;
  /** While nobody waits. */
  otherwise: ReactNode;
}) {
  const { t, locale } = useAdmin();
  if (c.snoozedUntil && new Date(c.snoozedUntil).getTime() > Date.now())
    return (
      <span className="sa-pill">
        {t('admin.snoozeUntil', {
          date: formatSnooze(c.snoozedUntil, locale),
        })}
      </span>
    );
  const arrives = answeredUntil(c);
  if (arrives && c.status !== 'resolved')
    return (
      <span
        className="sa-pill sa-scheduled"
        title={t('admin.scheduledFor', {
          date: formatSnooze(arrives, locale),
        })}>
        <Svg d={paths.clock} />
        <span className="sa-sr-only">{t('admin.scheduled')} </span>
        {formatDelivery(arrives, locale)}
      </span>
    );
  if (!c.waitingSince || c.status === 'resolved') return otherwise;
  const time = duration(c.waitingSince, locale);
  return (
    <span
      className="sa-pill"
      data-tone={toneOf(c)}
      title={t('admin.waiting', { time })}>
      {time}
    </span>
  );
}

function PriorityPill({ priority }: { priority: string }) {
  const { me, priorityName } = useAdmin();
  // The two highest are the ones worth a colour.
  if (!me.priorities.slice(-2).includes(priority)) return null;
  return (
    <span
      className="sa-pill"
      data-tone={priority === me.priorities.at(-1) ? 'urgent' : 'high'}>
      {priorityName(priority)}
    </span>
  );
}

function UnreadDot() {
  const { t } = useAdmin();
  return (
    <span className="sa-dot">
      <span className="sa-sr-only">{t('admin.unread')} </span>
    </span>
  );
}

/** Tier, deadline, rating and tags; a tag is a button where it can narrow the list. */
function Pills({
  c,
  onTag,
}: {
  c: ConversationRow;
  onTag?: (tag: string) => void;
}) {
  const { t, locale } = useAdmin();
  return (
    <>
      {c.heldUntil && !answeredUntil(c) && <ScheduledPill at={c.heldUntil} />}
      {c.tier && <span className="sa-pill">{c.tier}</span>}
      {c.slaDueAt && c.status !== 'resolved' && !meets(c, c.slaDueAt) && (
        <DueChip t={t} locale={locale} dueAt={c.slaDueAt} />
      )}
      {c.rating && <RatingChip t={t} rating={c.rating} score={c.ratingScore} />}
      {c.tags.map(name =>
        onTag ? (
          <button
            key={name}
            type="button"
            className="sa-pill sa-tag"
            aria-label={`${t('admin.tagFilter')}: ${name}`}
            onClick={() => onTag(name)}>
            {name}
          </button>
        ) : (
          <span key={name} className="sa-pill sa-tag">
            {name}
          </span>
        )
      )}
    </>
  );
}

/** The inbox's rows. `j` and `k` move through them, Enter opens one and `x` selects it. */
export function ConversationList({
  rows,
  onOpen,
  onTag,
  selected,
  onSelect,
}: {
  rows: ConversationRow[];
  onOpen: (id: string) => void;
  /** Narrows the list to a tag. */
  onTag: (tag: string) => void;
  /** Adds a checkbox to each row; with shift, a box's change extends to the range from the last box toggled. */
  selected?: string[];
  onSelect: (ids: string[]) => void;
}) {
  const { t, href, locale, inboxName, me, route } = useAdmin();
  const toneOf = useWaitTone();
  // By id: polling re-sorts the rows and a filter swaps them.
  const [activeId, setActiveId] = useState<string | null>(null);
  // -1 until the first j/k or an open thread: the cursor shows only once someone uses it.
  const active = rows.findIndex(r => r.id === (activeId ?? route.conversation));
  const list = useRef<HTMLUListElement>(null);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const toggle = (id: string, range: boolean) => {
    if (!selected) return;
    const from = rows.findIndex(r => r.id === anchorId);
    const to = rows.findIndex(r => r.id === id);
    const ids =
      range && from !== -1
        ? rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(r => r.id)
        : [id];
    onSelect(
      selected.includes(id)
        ? selected.filter(s => !ids.includes(s))
        : [...new Set([...selected, ...ids])]
    );
    setAnchorId(id);
  };

  // The cursor and the thread the queue moves on to can be far down the list.
  const cursor = rows[active]?.id;
  useEffect(() => {
    if (!cursor) return;
    list.current
      ?.querySelector('[data-active="true"]')
      // Optional: jsdom has no layout and so does not implement it.
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [cursor]);

  const row = rows[active];
  const move = (to: number) => setActiveId(rows[to]?.id ?? null);
  const open = (id: string) => {
    setActiveId(id);
    onOpen(id);
  };
  // A narrow container hides the list behind an open thread, and its keys go with it.
  const shown = (run: (e: KeyboardEvent) => void) => (e: KeyboardEvent) => {
    if (list.current?.checkVisibility?.() !== false) run(e);
  };
  useShortcuts({
    j: shown(() =>
      move(active === -1 ? 0 : Math.min(active + 1, rows.length - 1))
    ),
    k: shown(() => move(active === -1 ? 0 : Math.max(active - 1, 0))),
    Enter: shown(() => row && open(row.id)),
    x: shown(e => row && toggle(row.id, e.shiftKey)),
  });

  return (
    <ul className="sa-rows" ref={list}>
      {rows.map((c, index) => (
        <li
          key={c.id}
          data-unread={c.unread || undefined}
          data-active={index === active}
          data-selected={selected?.includes(c.id) || undefined}
          aria-current={c.id === route.conversation || undefined}>
          <span className="sa-row-mark">
            <Avatar name={c.contact?.name ?? c.contact?.email ?? null} />
            {selected && (
              <span className="sa-check">
                <input
                  type="checkbox"
                  aria-label={t('admin.selectRow', { reference: c.reference })}
                  checked={selected.includes(c.id)}
                  onChange={e =>
                    toggle(c.id, (e.nativeEvent as MouseEvent).shiftKey)
                  }
                />
              </span>
            )}
          </span>
          <div className="sa-row-main">
            <div className="sa-row-top">
              <span className="sa-row-who">
                {c.contact?.name ?? c.contact?.email}
              </span>
              {c.viewers?.length ? (
                <ViewerStack t={t} viewers={c.viewers} />
              ) : null}
              <span className="sa-row-time num">
                <Wait
                  c={c}
                  toneOf={toneOf}
                  otherwise={
                    <time className="sa-fine" dateTime={c.lastMessageAt}>
                      {relativeTime(c.lastMessageAt, locale)}
                    </time>
                  }
                />
              </span>
            </div>
            {/* Its box covers the row, so a click anywhere in it opens the conversation. */}
            <a
              className="sa-row-link"
              href={href({ ...route, conversation: c.id })}
              onClick={e => {
                e.preventDefault();
                open(c.id);
              }}>
              {c.unread && <UnreadDot />}
              <span className="sa-sr-only">{c.reference} </span>
              {c.subject ?? t(`agentType.${c.type}`)}
            </a>
            {c.preview &&
              !c.preview.startsWith((c.subject ?? '').replace(/…$/, '')) && (
                <span className="sa-preview">{c.preview}</span>
              )}
            <div className="sa-meta">
              <span className="sa-fine">
                <span className="num" aria-hidden="true">
                  {c.reference}
                </span>{' '}
                · {t(`agentType.${c.type}`)}
                {me.inboxes.length > 1 &&
                  !route.inbox &&
                  ` · ${inboxName(c.inbox)}`}
              </span>
              <PriorityPill priority={c.priority} />
              <Pills c={c} onTag={onTag} />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The conversations of one contact or company, on their page. */
export function ConversationTable({
  rows,
  onOpen,
  hideContact = false,
}: {
  rows: ConversationRow[];
  onOpen: (id: string) => void;
  /** On a contact's own page, where the column would repeat them. */
  hideContact?: boolean;
}) {
  const { t, href, inboxName, me } = useAdmin();
  const toneOf = useWaitTone();
  const top = me.priorities.slice(-2);
  const showPriority = rows.some(r => top.includes(r.priority));

  return (
    <div className="sa-table-wrap">
      <table className="sa-table">
        <thead>
          <tr>
            <th>{t('admin.waitingCol')}</th>
            <th>{t('admin.subjectCol')}</th>
            {!hideContact && <th>{t('admin.contact')}</th>}
            <th>{t('admin.status')}</th>
            {showPriority && <th>{t('admin.priority')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(c => (
            <tr
              key={c.id}
              data-unread={c.unread || undefined}
              onClick={() => onOpen(c.id)}>
              <td className="num">
                <Wait
                  c={c}
                  toneOf={toneOf}
                  otherwise={<span className="sa-fine">—</span>}
                />
              </td>
              <td>
                <div className="sa-cell">
                  <span
                    className="sa-type"
                    data-type={c.type}
                    title={t(`agentType.${c.type}`)}>
                    <Svg d={TYPE_ICONS[c.type] ?? TYPE_ICONS.question ?? ''} />
                  </span>
                  <div className="sa-cell-title">
                    <a
                      href={href({ conversation: c.id })}
                      onClick={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onOpen(c.id);
                      }}>
                      {c.unread && <UnreadDot />}
                      <span className="num sa-fine">{c.reference}</span>{' '}
                      {c.subject ?? t(`agentType.${c.type}`)}
                    </a>
                    <div className="sa-meta">
                      <span className="sa-fine">
                        {t(`agentType.${c.type}`)} · {inboxName(c.inbox)}
                      </span>
                      <Pills c={c} />
                    </div>
                  </div>
                </div>
              </td>
              {!hideContact && (
                <td>
                  {c.contact && (
                    <span className="sa-who">
                      <Avatar name={c.contact.name ?? c.contact.email} />
                      <span>{c.contact.name ?? c.contact.email}</span>
                    </span>
                  )}
                </td>
              )}
              <td>
                <span className="sa-pill" data-status={shownStatus(c)}>
                  {t(`agentStatus.${shownStatus(c)}`)}
                </span>
              </td>
              {showPriority && (
                <td>
                  <PriorityPill priority={c.priority} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
