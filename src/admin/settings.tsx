import { useEffect, useState } from 'react';

import { AI_FEATURES, type AiFeature } from '../ai-features';
import type { Locale } from '../config';
import { useResource } from '../ui/api';
import { relativeTime, translator } from '../ui/i18n';
import { RichEditor } from '../ui/rich-editor';
import { useAdmin } from './context';
import { formatSnooze, localInput } from './snooze';
import { humanizeKey, LoadError, useToast } from './ui';

const LOCALES: { key: Locale; label: string }[] = [
  { key: 'en', label: 'English' },
  { key: 'de', label: 'Deutsch' },
  { key: 'fr', label: 'Français' },
  { key: 'it', label: 'Italiano' },
];

type TeamMember = {
  id: string;
  name: string | null;
  email: string | null;
  role: 'agent' | 'supervisor' | 'viewer';
};

type AuditRow = {
  id: string;
  agentId: string | null;
  agentName: string | null;
  action: string;
  target: string | null;
  targetName: string | null;
  targetReference: string | null;
  data: { fields?: string[] };
  createdAt: string;
};

const fieldName = (field: string) => humanizeKey(field.replace(/Id$/, ''));

/** Entries on one page of the audit log. */
const PAGE = 25;

/** Entries this close together, by one agent on one thing, read as one change. */
const GROUP_MS = 30 * 60_000;
const LINKED: Record<string, string> = {
  conversations: 'conversation',
  contacts: 'contact',
  companies: 'company',
};

function groupAudit(entries: AuditRow[]) {
  const groups: AuditRow[][] = [];
  for (const e of entries) {
    const last = groups.at(-1);
    const head = last?.at(-1);
    if (
      last &&
      head &&
      head.agentId === e.agentId &&
      (head.target ?? head.action) === (e.target ?? e.action) &&
      new Date(head.createdAt).toDateString() ===
        new Date(e.createdAt).toDateString() &&
      Date.parse(head.createdAt) - Date.parse(e.createdAt) < GROUP_MS
    ) {
      last.push(e);
    } else {
      groups.push([e]);
    }
  }
  return groups;
}

/** What the team changed, for a supervisor; 403 means the host hands out roles and this agent is not one. */
export function AuditLog() {
  const { api, t, locale, href, navigate } = useAdmin();
  const [agentId, setAgentId] = useState('');
  // The last entry of each page before this one; empty on the newest page.
  const [pages, setPages] = useState<AuditRow[]>([]);
  const before = pages.at(-1);
  const query = new URLSearchParams({
    // One more than a page, to know whether an older one exists.
    limit: String(PAGE + 1),
    ...(agentId && { agentId }),
    ...(before && { before: before.createdAt, beforeId: before.id }),
  }).toString();
  const log = useResource(
    () => api<{ entries: AuditRow[] }>(`agent/audit?${query}`),
    `audit:${query}`
  );
  const team = useResource(
    () => api<{ agents: TeamMember[] }>('agent/agents'),
    'agents'
  );
  if (log.error)
    return (
      <div className="sa">
        <LoadError t={t} onRetry={log.refresh} />
      </div>
    );
  const fetched = log.data?.entries ?? [];
  const entries = fetched.slice(0, PAGE);
  const older = fetched.length > PAGE;
  const action = (a: string) => {
    const phrase = t(`audit.${a}`);
    return phrase === `audit.${a}` ? a : phrase;
  };
  const day = (iso: string) => {
    const days = Math.round(
      (new Date(iso).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) /
        86_400_000
    );
    const label =
      days > -2
        ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(
            days,
            'day'
          )
        : new Date(iso).toLocaleDateString(locale, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          });
    return label.charAt(0).toUpperCase() + label.slice(1);
  };
  const target = (e: AuditRow) => {
    const label = [e.targetReference, e.targetName].filter(Boolean).join(' ');
    if (!label || !e.target) return null;
    const key = LINKED[e.action.split(' ')[1]?.split('/')[0] ?? ''];
    if (!key) return <span>{label}</span>;
    const id = e.target;
    return (
      <a
        href={href({ [key]: id })}
        onClick={ev => {
          ev.preventDefault();
          navigate({ [key]: id });
        }}>
        {label}
      </a>
    );
  };
  const fields = (rows: AuditRow[]) => [
    ...new Set(rows.flatMap(r => r.data.fields ?? [])),
  ];
  const groups = groupAudit(entries);
  return (
    <div className="sa">
      <div className="sa-card sa-audit">
        <div className="sa-toolbar">
          <h3 className="sa-grow">{t('admin.auditTitle')}</h3>
          <select
            className="sa-select"
            aria-label={t('admin.auditAgent')}
            value={agentId}
            onChange={e => {
              setAgentId(e.target.value);
              setPages([]);
            }}>
            <option value="">{t('admin.auditAllAgents')}</option>
            {team.data?.agents.map(a => (
              <option key={a.id} value={a.id}>
                {a.name ?? a.email}
              </option>
            ))}
          </select>
        </div>
        <p className="sa-muted">{t('admin.auditHint')}</p>
        {log.data && entries.length === 0 && (
          <p className="sa-fine">{t('admin.auditEmpty')}</p>
        )}
        {groups.map((group, index) => {
          const [first] = group as [AuditRow, ...AuditRow[]];
          const last = group.at(-1) as AuditRow;
          const previous = groups[index - 1]?.[0];
          const actions = [...new Set(group.map(e => e.action))];
          const changed = fields(group);
          return (
            <section key={first.id} className="sa-audit-entry">
              {(!previous ||
                new Date(previous.createdAt).toDateString() !==
                  new Date(first.createdAt).toDateString()) && (
                <h4 className="sa-audit-day">{day(first.createdAt)}</h4>
              )}
              <div className="sa-toolbar sa-fine">
                <time dateTime={first.createdAt}>
                  {group.length > 1 &&
                    `${new Date(last.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}–`}
                  {new Date(first.createdAt).toLocaleTimeString(locale, {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
                <strong>{first.agentName ?? t('event.formerAgent')}</strong>
                <span>
                  {actions
                    .map(a => {
                      const count = group.filter(e => e.action === a).length;
                      return count > 1 ? `${action(a)} ×${count}` : action(a);
                    })
                    .join(' · ')}
                </span>
                {target(first)}
              </div>
              {changed.length > 0 && (
                <p className="sa-fine sa-muted">
                  {t('admin.auditFields', {
                    fields: changed.map(fieldName).join(', '),
                  })}
                </p>
              )}
              {group.length > 1 && (
                <details className="sa-details">
                  <summary>
                    {t('admin.auditChanges', { count: String(group.length) })}
                  </summary>
                  {group.map(e => (
                    <div key={e.id} className="sa-toolbar sa-fine">
                      <span>{action(e.action)}</span>
                      {e.data.fields && (
                        <span className="sa-muted">
                          {e.data.fields.map(fieldName).join(', ')}
                        </span>
                      )}
                      <span className="sa-grow" />
                      <time dateTime={e.createdAt}>
                        {relativeTime(e.createdAt, locale)}
                      </time>
                    </div>
                  ))}
                </details>
              )}
            </section>
          );
        })}
        {(pages.length > 0 || older) && (
          <div className="sa-toolbar">
            <button
              type="button"
              className="sa-btn"
              disabled={pages.length === 0}
              onClick={() => setPages(list => list.slice(0, -1))}>
              {t('admin.newer')}
            </button>
            <span className="sa-grow" />
            <button
              type="button"
              className="sa-btn"
              disabled={!older}
              onClick={() => {
                const last = entries.at(-1);
                if (last) setPages(list => [...list, last]);
              }}>
              {t('admin.older')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** What the AI may do for the team; only shown when the host configured one. */
function AiSettings() {
  const { api, t, readOnly, refreshMe } = useAdmin();
  const toast = useToast();
  const saved = useResource(
    () => api<{ ai: Record<AiFeature, boolean> }>('agent/settings'),
    'settings'
  );
  const [ai, setAi] = useState<Record<AiFeature, boolean> | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (saved.data) setAi(saved.data.ai);
  }, [saved.data]);
  if (!ai) return null;
  return (
    <form
      className="sa-card"
      onSubmit={async e => {
        e.preventDefault();
        setError(false);
        try {
          await api('agent/settings', { method: 'PUT', body: { ai } });
          await refreshMe();
          toast.show(t('admin.saved'));
        } catch {
          setError(true);
        }
      }}>
      <h3>{t('admin.aiTitle')}</h3>
      <p className="sa-muted">{t('admin.aiHint')}</p>
      <div className="sa-ai-features">
        {AI_FEATURES.map(feature => (
          <label key={feature} className="sa-toggle">
            <input
              type="checkbox"
              checked={ai[feature]}
              disabled={readOnly}
              onChange={e => setAi({ ...ai, [feature]: e.target.checked })}
            />
            {t(`admin.ai.${feature}`)}
          </label>
        ))}
      </div>
      {!readOnly && (
        <div className="sa-toolbar">
          <span className="sa-grow" />
          <button type="submit" className="sa-btn sa-primary">
            {t('admin.save')}
          </button>
        </div>
      )}
      {error && <p className="sa-error">{t('admin.error')}</p>}
      {toast.node}
    </form>
  );
}

/** Everyone who still gets agent mail; removing someone stops it until they open the admin again. */
function Team() {
  const { api, t, me, readOnly } = useAdmin();
  const team = useResource(
    () => api<{ agents: TeamMember[] }>('agent/agents'),
    'agents'
  );
  const [error, setError] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  return (
    <div className="sa-card">
      <h3>{t('admin.teamTitle')}</h3>
      <p className="sa-muted">{t('admin.teamHint')}</p>
      {team.data?.agents.map(a => (
        <div key={a.id} className="sa-toolbar">
          <span className="sa-grow">
            {a.name ?? a.email}
            {a.name && a.email && (
              <span className="sa-muted"> · {a.email}</span>
            )}
            {a.role !== 'agent' && (
              <span className="sa-pill" style={{ marginInlineStart: 8 }}>
                {t(`admin.role.${a.role}`)}
              </span>
            )}
          </span>
          {a.id !== me.agent.id && !readOnly && (
            <button
              type="button"
              className="sa-btn sa-ghost"
              onBlur={() => setConfirming(null)}
              onClick={async () => {
                // Removing hands their conversations back to the team.
                if (confirming !== a.id) {
                  setConfirming(a.id);
                  return;
                }
                setConfirming(null);
                setError(false);
                try {
                  await api(`agent/agents/${a.id}`, { method: 'DELETE' });
                  await team.refresh();
                } catch {
                  setError(true);
                }
              }}>
              {confirming === a.id
                ? t('admin.teamConfirmRemove')
                : t('admin.teamRemove')}
            </button>
          )}
        </div>
      ))}
      {error && <p className="sa-error">{t('admin.error')}</p>}
    </div>
  );
}

type ClosedDay = { date: string; name?: string };

/** The days the team does not work, which every schedule with hours skips. */
function ClosedDays() {
  const { api, t, locale, readOnly } = useAdmin();
  const toast = useToast();
  const saved = useResource(
    () => api<{ closed?: ClosedDay[] }>('agent/settings'),
    'settings'
  );
  const [days, setDays] = useState<ClosedDay[] | null>(null);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState(false);
  useEffect(() => {
    if (saved.data) setDays(saved.data.closed ?? []);
  }, [saved.data]);
  if (!days) return null;
  const format = (day: string) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, {
      weekday: 'short',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const add = () => {
    if (!date) return;
    setDays(list =>
      [
        ...(list ?? []).filter(d => d.date !== date),
        { date, ...(name.trim() ? { name: name.trim() } : {}) },
      ].sort((a, b) => a.date.localeCompare(b.date))
    );
    setDate('');
    setName('');
  };
  return (
    <form
      className="sa-card"
      onSubmit={async e => {
        e.preventDefault();
        setError(false);
        try {
          await api('agent/settings', {
            method: 'PUT',
            body: { closed: days },
          });
          toast.show(t('admin.saved'));
        } catch {
          setError(true);
        }
      }}>
      <h3>{t('admin.closedTitle')}</h3>
      <p className="sa-muted">{t('admin.closedHint')}</p>
      {days.length === 0 && <p className="sa-fine">{t('admin.closedEmpty')}</p>}
      {days.map(d => (
        <div key={d.date} className="sa-toolbar">
          <span className="sa-grow">
            {format(d.date)}
            {d.name && <span className="sa-muted"> · {d.name}</span>}
          </span>
          {!readOnly && (
            <button
              type="button"
              className="sa-btn sa-ghost"
              onClick={() =>
                setDays(list => (list ?? []).filter(x => x !== d))
              }>
              {t('admin.teamRemove')}
            </button>
          )}
        </div>
      ))}
      {!readOnly && (
        <div className="sa-toolbar sa-closed-add">
          <label className="sa-field">
            {t('admin.closedDate')}
            <input
              type="date"
              className="sa-input"
              value={date}
              onChange={e => setDate(e.target.value)}
            />
          </label>
          <label className="sa-field sa-grow">
            {t('admin.closedName')}
            <input
              className="sa-input"
              maxLength={100}
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
              }}
            />
          </label>
          <button
            type="button"
            className="sa-btn"
            disabled={!date}
            onClick={add}>
            {t('admin.closedAdd')}
          </button>
        </div>
      )}
      {!readOnly && (
        <div className="sa-toolbar">
          <span className="sa-grow" />
          <button type="submit" className="sa-btn sa-primary">
            {t('admin.save')}
          </button>
        </div>
      )}
      {error && <p className="sa-error">{t('admin.error')}</p>}
      {toast.node}
    </form>
  );
}

/** Who hears about new requests: everyone seen lately, or the team members chosen here. */
function Recipients() {
  const { api, t, readOnly } = useAdmin();
  const toast = useToast();
  const saved = useResource(
    () => api<{ recipients?: string[] }>('agent/settings'),
    'settings'
  );
  const team = useResource(
    () => api<{ agents: TeamMember[] }>('agent/agents'),
    'agents'
  );
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [mode, setMode] = useState<'recent' | 'chosen'>('recent');
  const [error, setError] = useState<'pick' | 'save' | null>(null);
  useEffect(() => {
    if (!saved.data) return;
    const ids = saved.data.recipients ?? [];
    setChosen(ids);
    setMode(ids.length ? 'chosen' : 'recent');
  }, [saved.data]);
  if (!chosen) return null;
  const radio = (value: 'recent' | 'chosen', label: string) => (
    <label className="sa-toggle">
      <input
        type="radio"
        name="recipients"
        checked={mode === value}
        disabled={readOnly}
        onChange={() => {
          setError(null);
          setMode(value);
        }}
      />
      {label}
    </label>
  );
  return (
    <form
      className="sa-card"
      onSubmit={async e => {
        e.preventDefault();
        if (mode === 'chosen' && chosen.length === 0) {
          setError('pick');
          return;
        }
        setError(null);
        try {
          await api('agent/settings', {
            method: 'PUT',
            body: { recipients: mode === 'chosen' ? chosen : [] },
          });
          toast.show(t('admin.saved'));
        } catch {
          setError('save');
        }
      }}>
      <h3>{t('admin.recipientsTitle')}</h3>
      <p className="sa-muted">{t('admin.recipientsHint')}</p>
      <div className="sa-choices">
        {radio('recent', t('admin.recipientsRecent'))}
        {radio('chosen', t('admin.recipientsChosen'))}
      </div>
      {mode === 'chosen' && (
        <fieldset
          className="sa-choices sa-indent"
          aria-label={t('admin.recipientsChosen')}>
          {team.data?.agents.map(a => (
            <label key={a.id} className="sa-toggle">
              <input
                type="checkbox"
                disabled={readOnly || (!a.email && !chosen.includes(a.id))}
                checked={chosen.includes(a.id)}
                onChange={e => {
                  setError(null);
                  setChosen(list =>
                    e.target.checked
                      ? [...(list ?? []), a.id]
                      : (list ?? []).filter(id => id !== a.id)
                  );
                }}
              />
              {a.name ?? a.email}
              {!a.email && (
                <span className="sa-muted"> · {t('admin.noEmail')}</span>
              )}
            </label>
          ))}
          <p className="sa-fine sa-muted">{t('admin.recipientsJoin')}</p>
        </fieldset>
      )}
      {!readOnly && (
        <div className="sa-toolbar">
          <span className="sa-grow" />
          <button type="submit" className="sa-btn sa-primary">
            {t('admin.save')}
          </button>
        </div>
      )}
      {error === 'pick' && (
        <p className="sa-error">{t('admin.recipientsPick')}</p>
      )}
      {error === 'save' && <p className="sa-error">{t('admin.error')}</p>}
      {toast.node}
    </form>
  );
}

/** One language at a time; a dot marks the ones that have a text. */
function LanguageTabs({
  language,
  onChange,
  filled,
}: {
  language: Locale;
  onChange: (language: Locale) => void;
  filled: (language: Locale) => boolean;
}) {
  const { t } = useAdmin();
  return (
    <fieldset className="sa-seg" aria-label={t('admin.language')}>
      {LOCALES.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === language}
          onClick={() => onChange(key)}>
          {label}
          {filled(key) && (
            <span className="sa-count" aria-hidden="true">
              {' '}
              •
            </span>
          )}
        </button>
      ))}
    </fieldset>
  );
}

type NoticeSetting = {
  enabled: boolean;
  until: string | null;
  inboxes: string[];
  title: Partial<Record<Locale, string>>;
  text: Partial<Record<Locale, string>>;
};

const MAX_NOTICE = 1000;
const hasVersion = (n: NoticeSetting, l: Locale) =>
  Boolean(n.title[l]?.trim() || n.text[l]?.trim());
/** As the field shows it, in the agent's own time zone. */
const endInput = (until: string | null) => until && localInput(new Date(until));

/** What the widget says before anyone writes. */
function Notice() {
  const { api, t, locale, readOnly, me, inboxName } = useAdmin();
  const toast = useToast();
  const saved = useResource(
    () => api<{ notice?: NoticeSetting | null }>('agent/settings'),
    'settings'
  );
  const [notice, setNotice] = useState<NoticeSetting | null>(null);
  const [language, setLanguage] = useState<Locale>(locale);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!saved.data) return;
    const { inboxes = [], ...stored } = saved.data.notice ?? {
      enabled: false,
      until: null,
      title: {},
      text: {},
    };
    // Only what loaded first: a save must not replace what was typed since.
    setNotice(
      draft =>
        draft ?? {
          ...stored,
          until: endInput(stored.until),
          // Stored empty for every inbox, shown as all of them ticked.
          inboxes: me.inboxes.filter(
            i => !inboxes.length || inboxes.includes(i)
          ),
        }
    );
  }, [saved.data, me.inboxes]);
  if (!notice) return null;

  const live = saved.data?.notice;
  const named = live?.inboxes ?? [];
  const status =
    !live?.enabled ||
    !LOCALES.some(l => hasVersion(live, l.key)) ||
    (named.length > 0 && !named.some(i => me.inboxes.includes(i)))
      ? t('admin.noticeOff')
      : !live.until
        ? t('admin.noticeOn')
        : t(
            new Date(live.until) > new Date()
              ? 'admin.noticeOnUntil'
              : 'admin.noticeEnded',
            { date: formatSnooze(live.until, locale) }
          );
  // A single inbox needs no choice, unless the notice was for one that is gone.
  const choice = me.inboxes.length > 1 || named.length > 0;
  const change = (part: Partial<NoticeSetting>) => {
    setError('');
    setNotice({ ...notice, ...part });
  };
  return (
    <form
      className="sa-card"
      onSubmit={async e => {
        e.preventDefault();
        const long = LOCALES.find(
          l => (notice.text[l.key]?.trim().length ?? 0) > MAX_NOTICE
        );
        if (long) {
          setLanguage(long.key);
          setError(t('admin.noticeLong', { max: String(MAX_NOTICE) }));
          return;
        }
        if (notice.enabled && !LOCALES.some(l => hasVersion(notice, l.key))) {
          setError(t('admin.noticeEmpty'));
          return;
        }
        if (notice.inboxes.length === 0) {
          setError(t('admin.noticePick'));
          return;
        }
        setError('');
        const all = notice.inboxes.length === me.inboxes.length;
        const { until } = notice;
        try {
          const next = {
            ...notice,
            // Two times read the same when the clocks go back, so one that was not edited stays as it is.
            until:
              live && until === endInput(live.until)
                ? live.until
                : until && new Date(until).toISOString(),
            inboxes: all ? [] : notice.inboxes,
          };
          await api('agent/settings', {
            method: 'PUT',
            body: { notice: next },
          });
          saved.setData({ notice: next });
          toast.show(t('admin.saved'));
        } catch {
          setError(t('admin.error'));
        }
      }}>
      <div className="sa-toolbar">
        <h3 style={{ marginInlineEnd: 'auto' }}>{t('admin.noticeTitle')}</h3>
        <span className="sa-pill">{status}</span>
      </div>
      <p className="sa-muted">{t('admin.noticeHint')}</p>
      <LanguageTabs
        language={language}
        onChange={setLanguage}
        filled={l => hasVersion(notice, l)}
      />
      <label className="sa-field">
        {t('admin.title')}
        <input
          className="sa-input"
          maxLength={120}
          readOnly={readOnly}
          value={notice.title[language] ?? ''}
          onChange={e =>
            change({ title: { ...notice.title, [language]: e.target.value } })
          }
        />
      </label>
      <div className="sa-field">
        <span aria-hidden="true">{t('admin.body')}</span>
        <RichEditor
          key={language}
          className="rt-dialog"
          label={t('admin.body')}
          value={notice.text[language] ?? ''}
          onChange={text =>
            change({ text: { ...notice.text, [language]: text } })
          }
          t={t}
          toolbar={!readOnly}
          readOnly={readOnly}
        />
      </div>
      <label className="sa-field" style={{ justifySelf: 'start' }}>
        {t('admin.noticeUntil')}
        <input
          type="datetime-local"
          className="sa-input"
          disabled={readOnly}
          // An end that has passed may stay on a notice that is off.
          min={notice.enabled ? localInput(new Date()) : undefined}
          value={notice.until ?? ''}
          onChange={e => change({ until: e.target.value || null })}
        />
      </label>
      {choice && (
        <fieldset className="sa-choices">
          <legend className="sa-field">{t('admin.inboxes')}</legend>
          {me.inboxes.map(key => (
            <label key={key} className="sa-toggle">
              <input
                type="checkbox"
                disabled={readOnly}
                checked={notice.inboxes.includes(key)}
                onChange={e =>
                  change({
                    inboxes: e.target.checked
                      ? [...notice.inboxes, key]
                      : notice.inboxes.filter(i => i !== key),
                  })
                }
              />
              {inboxName(key)}
            </label>
          ))}
        </fieldset>
      )}
      <div className="sa-toolbar">
        <div className="sa-choices sa-grow">
          <label className="sa-toggle">
            <input
              type="checkbox"
              disabled={readOnly}
              checked={notice.enabled}
              onChange={e => change({ enabled: e.target.checked })}
            />
            {t('admin.noticeShow')}
          </label>
        </div>
        {!readOnly && (
          <button type="submit" className="sa-btn sa-primary">
            {t('admin.save')}
          </button>
        )}
      </div>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {toast.node}
    </form>
  );
}

export function Settings() {
  const { api, t, readOnly, me } = useAdmin();
  const toast = useToast();
  const saved = useResource(
    () =>
      api<{ confirmation: Partial<Record<Locale, string>> }>('agent/settings'),
    'settings'
  );
  const [error, setError] = useState(false);
  const [confirmation, setConfirmation] = useState<
    Partial<Record<Locale, string>>
  >({});
  const [language, setLanguage] = useState<Locale>('en');
  useEffect(() => {
    if (saved.data) setConfirmation(saved.data.confirmation);
  }, [saved.data]);

  return (
    <div className="sa">
      <div className="sa-cols">
        <div className="sa">
          <Notice />
          <form
            className="sa-card"
            onSubmit={async e => {
              e.preventDefault();
              setError(false);
              try {
                await api('agent/settings', {
                  method: 'PUT',
                  body: { confirmation },
                });
                toast.show(t('admin.saved'));
              } catch {
                setError(true);
              }
            }}>
            <h3>{t('admin.confirmationTitle')}</h3>
            <p className="sa-muted">{t('admin.confirmationHint')}</p>
            <LanguageTabs
              language={language}
              onChange={setLanguage}
              filled={l => Boolean(confirmation[l]?.trim())}
            />
            <textarea
              key={language}
              className="sa-textarea"
              aria-label={LOCALES.find(l => l.key === language)?.label}
              maxLength={1000}
              readOnly={readOnly}
              // The default shows what is sent while this stays empty.
              placeholder={translator(language)('thread.confirmEmail')}
              value={confirmation[language] ?? ''}
              onChange={e =>
                setConfirmation(c => ({ ...c, [language]: e.target.value }))
              }
            />
            {!readOnly && (
              <div className="sa-toolbar">
                <span className="sa-grow" />
                <button type="submit" className="sa-btn sa-primary">
                  {t('admin.save')}
                </button>
              </div>
            )}
            {error && <p className="sa-error">{t('admin.error')}</p>}
            {toast.node}
          </form>
        </div>
        <div className="sa">
          <Recipients />
          <ClosedDays />
          {me.ai && <AiSettings />}
          <Team />
        </div>
      </div>
    </div>
  );
}
