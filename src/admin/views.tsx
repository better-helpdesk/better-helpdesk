import { type ReactNode, useEffect, useState } from 'react';

import { useResource } from '../ui/api';
import { HELPDESK_CHANGED, useAdmin } from './context';
import { Dialog, useOnce } from './ui';

export type SavedView = {
  id: string;
  name: string;
  query: string;
  shared: boolean;
  /** `null` when the server cannot apply the view's filters. */
  count: number | null;
};

const sameFilters = (query: string, current: Record<string, string>) => {
  const saved = Object.fromEntries(new URLSearchParams(query));
  const now = Object.fromEntries(
    Object.entries(current).filter(([, v]) => v !== '')
  );
  const keys = new Set([...Object.keys(saved), ...Object.keys(now)]);
  return [...keys].every(k => saved[k] === now[k]);
};

/** How many open conversations each entry of the sidebar holds, and how many are snoozed or have a scheduled reply. */
export type InboxCounts = {
  all: number;
  mine: number;
  unassigned: number;
  high: number;
  snoozed: number;
  scheduled?: number;
  inboxes: Record<string, number>;
};

/** Saved filter sets, the agent's own and the team's, and the links that save, rename and delete them, each placed by the caller. */
export function SavedViews({
  filters,
  children,
}: {
  /** The inbox's current filters; an empty value is no filter. */
  filters: Record<string, string>;
  children: (saved: {
    views: SavedView[];
    /** The view the current filters are, if any. */
    active: SavedView | undefined;
    counts: InboxCounts | undefined;
    actions: ReactNode;
  }) => ReactNode;
}) {
  const { api, t, readOnly } = useAdmin();
  const once = useOnce();
  const views = useResource(
    () => api<{ views: SavedView[]; counts: InboxCounts }>('agent/views'),
    'views',
    30_000
  );
  useEffect(() => {
    const refresh = () => void views.refresh();
    window.addEventListener(HELPDESK_CHANGED, refresh);
    return () => window.removeEventListener(HELPDESK_CHANGED, refresh);
  }, [views.refresh]);
  const [editing, setEditing] = useState<'save' | 'rename' | null>(null);
  const list = views.data?.views ?? [];
  const active = list.find(v => sameFilters(v.query, filters));
  const actions = (
    <>
      {active && readOnly && active.shared ? null : active ? (
        <>
          <button
            type="button"
            className="sa-link"
            onClick={() => setEditing('rename')}>
            {t('admin.renameView')}
          </button>
          <button
            type="button"
            className="sa-link"
            onClick={async () => {
              await api(`agent/views/${active.id}`, { method: 'DELETE' });
              await views.refresh();
            }}>
            {t('admin.deleteView')}
          </button>
        </>
      ) : (
        <button
          type="button"
          className="sa-link"
          onClick={() => setEditing('save')}>
          {t('admin.saveView')}
        </button>
      )}
      <Dialog
        open={editing !== null}
        title={t(editing === 'rename' ? 'admin.renameView' : 'admin.saveView')}
        onClose={() => setEditing(null)}>
        <form
          onSubmit={once(async e => {
            const form = new FormData(e.currentTarget);
            const name = String(form.get('name') ?? '').trim();
            if (editing === 'rename' && active) {
              await api(`agent/views/${active.id}`, {
                method: 'PATCH',
                body: { name },
              });
            } else {
              await api('agent/views', {
                body: {
                  name,
                  query: new URLSearchParams(
                    Object.entries(filters).filter(([, v]) => v !== '')
                  ).toString(),
                  shared: form.get('shared') === 'on',
                },
              });
            }
            setEditing(null);
            await views.refresh();
          })}>
          <h2>
            {t(editing === 'rename' ? 'admin.renameView' : 'admin.saveView')}
          </h2>
          <label className="sa-field">
            {t('admin.name')}
            <input
              className="sa-input"
              name="name"
              required
              maxLength={80}
              defaultValue={editing === 'rename' ? active?.name : ''}
            />
          </label>
          {editing === 'save' && !readOnly && (
            <label className="sa-toggle">
              <input type="checkbox" name="shared" />
              {t('admin.shareView')}
            </label>
          )}
          <div className="sa-dialog-foot">
            <button
              type="button"
              className="sa-btn"
              onClick={() => setEditing(null)}>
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

  return children({ views: list, active, counts: views.data?.counts, actions });
}
