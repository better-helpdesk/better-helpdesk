import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
} from 'react';

import { relativeTime } from '../ui/i18n';
import { RichEditor, type RichEditorHandle } from '../ui/rich-editor';
import { useAdmin } from './context';
import { formatDelivery, formatSnooze } from './snooze';
import { paths, Svg } from './ui';

type Held = {
  status: string;
  heldUntil?: string | null;
  heldStatus?: string | null;
};

/** The status agents go by: the one the conversation gets when its scheduled reply arrives. */
export const shownStatus = (c: Held) => c.heldStatus ?? c.status;

/** Answered, with only the minimum response time to wait for. */
export const answeredUntil = (c: Held) =>
  c.heldUntil && c.heldStatus !== 'open' ? c.heldUntil : null;

/** Whether the scheduled reply meets a deadline, which then needs no countdown. */
export const meets = (c: Held, dueAt: string) => {
  const until = answeredUntil(c);
  return until !== null && Date.parse(until) <= Date.parse(dueAt);
};

/** When a reply arrives that the customer cannot see yet. */
export function ScheduledPill({ at }: { at: string }) {
  const { t, locale } = useAdmin();
  return (
    <span className="sa-pill sa-scheduled" title={formatSnooze(at, locale)}>
      <Svg d={paths.clock} />
      {t('admin.scheduledFor', { date: formatDelivery(at, locale) })}
    </span>
  );
}

/** A reply in the thread that the customer does not see yet, with what an agent can do about it. */
export function ScheduledReply({
  name,
  at,
  together,
  crossed,
  mine,
  text,
  body,
  bubble,
  files,
  busy,
  onSend,
  onTime,
  onDelete,
  onEdit,
  onSave,
}: {
  name: string;
  at: string;
  /** How many go out with "Send now": this one, and those it must not overtake. */
  together: number;
  /** The customer wrote again after it was written. */
  crossed: boolean;
  mine: boolean;
  /** What its author has typed while rewriting it; null when not. */
  text: string | null;
  /** The text as it stands, and as the thread shows it. */
  body: string;
  bubble: ReactNode;
  files: ReactNode;
  busy: boolean;
  onSend: () => void;
  /** Asks for another time. */
  onTime: () => void;
  onDelete: () => void;
  /** Changes what is typed; null leaves the editor. */
  onEdit: (text: string | null) => void;
  onSave: () => void;
}) {
  const { t, locale, readOnly } = useAdmin();
  const when = useId();
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<RichEditorHandle>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const editing = text !== null;
  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) editor.current?.focus();
    else if (wasEditing.current) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  // Delivered while one of its buttons had focus: the message keeps it, not the composer,
  // where the next shortcut would be typed instead of run.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    return () => {
      const { activeElement } = el.getRootNode() as Document | ShadowRoot;
      if (el.contains(activeElement))
        el.closest<HTMLElement>('.sa-msg')?.focus();
    };
  }, []);
  const changed = editing && text.trim() !== '' && text !== body;

  return (
    <div ref={root} className="sa-held">
      <header>
        <strong>{name}</strong>
      </header>
      <div className="sa-held-card">
        <div className="sa-held-when">
          <p>
            <Svg d={paths.clock} />
            <span>
              <strong id={when} title={formatSnooze(at, locale)}>
                {t('admin.scheduledFor', { date: formatDelivery(at, locale) })}
              </strong>
              {Date.parse(at) > Date.now() && (
                <span className="sa-nowrap"> · {relativeTime(at, locale)}</span>
              )}
            </span>
          </p>
          {!readOnly && !editing && (
            <button
              type="button"
              className="sa-btn sa-ghost"
              aria-describedby={when}
              onClick={onTime}>
              {t('admin.changeTime')}
            </button>
          )}
        </div>
        <div className="sa-held-main">
          {editing ? (
            <>
              <RichEditor
                ref={editor}
                className="rt-dialog"
                t={t}
                label={`${t('admin.edit')}: ${t('admin.reply')}`}
                value={text}
                onChange={onEdit}
                onKeyDown={e => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    if (changed && !busy) onSave();
                  }
                  // Always taken: the thread around it would move focus to the list.
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    if (text === body) onEdit(null);
                  }
                }}
              />
              <p className="sa-fine">
                {t('admin.scheduledSaveBefore', {
                  date: formatDelivery(at, locale),
                })}
              </p>
            </>
          ) : (
            bubble
          )}
          {files}
          <p className="sa-crossed" role="status">
            {crossed && (
              <>
                <Svg d={paths.high} />
                <span>{t('admin.scheduledCrossed')}</span>
              </>
            )}
          </p>
          {!readOnly && (
            <div className="sa-row-actions">
              {editing ? (
                <>
                  <button
                    type="button"
                    className="sa-btn sa-ghost"
                    onClick={() => onEdit(null)}>
                    {t('admin.cancel')}
                  </button>
                  <button
                    type="button"
                    className="sa-btn sa-primary"
                    disabled={!changed || busy}
                    onClick={onSave}>
                    {t('admin.save')}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="sa-btn sa-ghost sa-quiet"
                    aria-describedby={when}
                    onClick={onDelete}>
                    {t('admin.delete')}
                  </button>
                  {mine && (
                    <button
                      ref={editButton}
                      type="button"
                      className="sa-btn sa-ghost"
                      aria-describedby={when}
                      onClick={() => onEdit(body)}>
                      {t('admin.edit')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="sa-btn"
                    aria-describedby={when}
                    onClick={onSend}>
                    {together > 1
                      ? t('admin.sendCountNow', { count: String(together) })
                      : t('admin.sendNow')}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
