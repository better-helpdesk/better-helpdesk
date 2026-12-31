import { useState } from 'react';

import { useAdmin } from './context';
import { formatSnooze, localInput, snoozePresets } from './snooze';
import { Dialog } from './ui';

const MINUTE = 60_000;
const YEAR = 365 * 24 * 60 * MINUTE;

/** Picks when a reply goes out: one of three times with a click, or any other. */
export function ScheduleDialog({
  open,
  title,
  current,
  soonest,
  deadline,
  onPick,
  onClose,
}: {
  open: boolean;
  title: string;
  /** The time it has now, when it has one. */
  current?: string;
  /** Before this the least wait would hold it anyway; null when there is none. */
  soonest: string | null;
  /** When the customer should have an answer, by the SLA policy. */
  deadline: { target: 'response' | 'reply'; at: string } | null;
  onPick: (deliverAt: string) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} title={title} onClose={onClose}>
      <Picker
        title={title}
        current={current}
        soonest={soonest}
        deadline={deadline}
        onPick={onPick}
        onClose={onClose}
      />
    </Dialog>
  );
}

function Picker({
  title,
  current,
  soonest,
  deadline,
  onPick,
  onClose,
}: Omit<Parameters<typeof ScheduleDialog>[0], 'open'>) {
  const { t, locale } = useAdmin();
  const [picked, setPicked] = useState(
    current ? localInput(new Date(current)) : ''
  );
  const [refused, setRefused] = useState<'past' | 'skipped' | null>(null);
  const from = Math.max(Date.now(), soonest ? Date.parse(soonest) : 0);
  const presets = snoozePresets(new Date()).filter(
    ([, date]) => date.getTime() >= from
  );
  const due = deadline && Date.parse(deadline.at);
  const misses = (date: Date) =>
    due !== null && due > Date.now() && date.getTime() > due;

  const pick = (date: Date) => {
    // The dialog may have stood open past it.
    if (date.getTime() <= Date.now()) setRefused('past');
    else onPick(date.toISOString());
  };

  return (
    <form
      onSubmit={e => {
        e.preventDefault();
        if (!picked) return;
        const date = new Date(picked);
        // In the hour the clocks skip, a Date moves on to the next one that exists.
        if (localInput(date) !== picked) setRefused('skipped');
        else pick(date);
      }}>
      <h2>{title}</h2>
      <div className="sa-times">
        {presets.map(([key, date]) => (
          <button
            key={key}
            type="button"
            className="sa-btn"
            onClick={() => pick(date)}>
            {t(`admin.snooze.${key}`)}
            <span className="sa-muted">{formatSnooze(date, locale)}</span>
          </button>
        ))}
      </div>
      <label className="sa-field">
        {t('admin.scheduleTime')}
        <input
          type="datetime-local"
          className="sa-input"
          required
          // The field knows whole minutes only, and the one under way has begun.
          min={localInput(new Date(Math.ceil(from / MINUTE) * MINUTE))}
          max={localInput(new Date(Date.now() + YEAR))}
          value={picked}
          onChange={e => {
            setPicked(e.target.value);
            setRefused(null);
          }}
        />
      </label>
      <p className="sa-fine">
        {t('admin.scheduleZone', {
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        })}
        {soonest && (
          <>
            <br />
            {t('admin.scheduleSoonest', {
              date: formatSnooze(soonest, locale),
            })}
          </>
        )}
      </p>
      <p className="sa-late" role="status">
        {deadline &&
          (presets.some(([, date]) => misses(date)) ||
            (picked !== '' && misses(new Date(picked)))) &&
          t('admin.scheduleLate', {
            target: t(`event.target.${deadline.target}`),
            date: formatSnooze(deadline.at, locale),
          })}
      </p>
      {refused && (
        <p className="sa-error" role="alert">
          {t(
            refused === 'past' ? 'admin.schedulePast' : 'admin.scheduleSkipped'
          )}
        </p>
      )}
      <div className="sa-dialog-foot">
        <button type="button" className="sa-btn" onClick={onClose}>
          {t('admin.cancel')}
        </button>
        <button type="submit" className="sa-btn sa-primary">
          {t('admin.scheduleAction')}
        </button>
      </div>
    </form>
  );
}
