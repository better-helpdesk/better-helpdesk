import {
  type BusinessHours,
  type ResolvedConfig,
  type SlaDuration,
  type SlaPolicy,
  withClosed,
} from './config';
import type { Conversation } from './db/store';
import { openDaysDeadline, openDeadline, openHoursBetween } from './ui/hours';

/** The clock a conversation runs on: its targets, counted in `hours` or round the clock. */
export type SlaClock = {
  hours: BusinessHours | null;
  respond: SlaDuration | null;
  resolve: SlaDuration | null;
  reply: SlaDuration | null;
};

/**
 * A target as hours of the clock it counts in, from `from`. Days become the
 * open hours until the same time that many open days later, so pausing,
 * warnings and breaches treat both alike; round the clock, a day is 24 hours.
 */
export function targetHours(
  target: SlaDuration,
  from: Date,
  hours: BusinessHours | null
): number {
  if (typeof target === 'number') return target;
  const days = Number(target.slice(0, -1));
  return hours
    ? openHoursBetween(from, openDaysDeadline(from, days, hours), hours)
    : days * 24;
}

export type SlaClockFor = (
  conversation: Pick<Conversation, 'inbox' | 'tier' | 'priority'>
) => SlaClock | null;

export type SlaTargetName = 'response' | 'resolution' | 'reply';

const HOUR = 3_600_000;

export function hoursBetween(
  from: Date,
  to: Date,
  hours: BusinessHours | null
) {
  return hours
    ? openHoursBetween(from, to, hours)
    : Math.max(0, to.getTime() - from.getTime()) / HOUR;
}

export function deadline(
  from: Date,
  afterHours: number,
  hours: BusinessHours | null
) {
  return hours
    ? openDeadline(from, afterHours, hours)
    : new Date(from.getTime() + afterHours * HOUR);
}

/** The policy a conversation falls under: its tier's, else the default; then the target for its priority. */
export function slaClockFor(
  config: Pick<ResolvedConfig, 'sla' | 'inboxes' | 'teamClosed'>
): SlaClockFor {
  return conversation => {
    const sla = config.sla;
    if (!sla) return null;
    const policy: SlaPolicy | undefined =
      (conversation.tier ? sla.tiers?.[conversation.tier] : undefined) ??
      sla.default;
    const target = policy?.targets[conversation.priority];
    if (!target) return null;
    const hours =
      target.hours ??
      policy?.hours ??
      config.inboxes[conversation.inbox]?.hours ??
      'always';
    return {
      hours: hours === 'always' ? null : withClosed(hours, config.teamClosed),
      respond: target.respond ?? null,
      resolve: target.resolve ?? null,
      reply: target.reply ?? null,
    };
  };
}

type ClockState = Pick<
  Conversation,
  | 'status'
  | 'createdAt'
  | 'firstRespondedAt'
  | 'respondBy'
  | 'resolveBy'
  | 'slaPausedAt'
  | 'slaPausedSeconds'
  | 'respondNotice'
  | 'resolveNotice'
  | 'replySince'
  | 'replyBy'
  | 'replyNotice'
>;

/** The deadlines a conversation starts with. The clock pauses at once unless it opens with the customer waiting. */
export function slaStart(
  clock: SlaClock | null,
  now: Date,
  { status, awaitingResponse }: { status: string; awaitingResponse: boolean }
): Partial<Conversation> {
  const respondBy =
    clock?.respond != null && awaitingResponse
      ? deadline(now, targetHours(clock.respond, now, clock.hours), clock.hours)
      : null;
  const resolveBy =
    clock?.resolve != null
      ? deadline(now, targetHours(clock.resolve, now, clock.hours), clock.hours)
      : null;
  const running = status === 'open';
  return {
    respondBy,
    resolveBy,
    slaPausedAt: running ? null : now,
    slaDueAt: running ? dueAt(respondBy, resolveBy, null) : null,
  };
}

function dueAt(
  respondBy: Date | null,
  resolveBy: Date | null,
  firstRespondedAt: Date | null,
  replyBy: Date | null = null
) {
  const pending = [
    ...(respondBy && !firstRespondedAt ? [respondBy] : []),
    ...(resolveBy ? [resolveBy] : []),
    ...(replyBy ? [replyBy] : []),
  ];
  return pending.length
    ? new Date(Math.min(...pending.map(d => d.getTime())))
    : null;
}

/**
 * The SLA fields after a change. The clock runs while the status is `open`
 * and pauses otherwise; on resume the resolution deadline moves by the time
 * paused, and on a new tier or priority the deadlines are set afresh from
 * the policy. A notice already sent stands unless its target moved into the
 * future, so a fresh warning and breach cycle runs on the new target.
 *
 * The reply clock starts on a customer message after the first response,
 * unless one already runs, and stops on a public agent reply or once the
 * conversation leaves `open`.
 */
export function slaPatch(
  clock: SlaClock | null,
  before: ClockState,
  next: {
    status: string;
    retarget?: boolean;
    firstRespondedAt?: Date;
    customerWrote?: boolean;
    agentReplied?: boolean;
  },
  now: Date
): Partial<Conversation> {
  const patch: Partial<Conversation> = {};
  const wasRunning = before.status === 'open';
  const runs = next.status === 'open';
  let pausedSeconds = before.slaPausedSeconds;
  if (wasRunning && !runs) {
    patch.slaPausedAt = now;
  } else if (!wasRunning && runs) {
    // One that never had a clock, such as an import, starts it now.
    pausedSeconds += Math.round(
      hoursBetween(
        before.slaPausedAt ?? before.createdAt,
        now,
        clock?.hours ?? null
      ) * 3600
    );
    patch.slaPausedAt = null;
    patch.slaPausedSeconds = pausedSeconds;
  }
  let { respondBy, resolveBy } = before;
  if (next.retarget) {
    respondBy =
      clock?.respond != null && !before.firstRespondedAt
        ? deadline(
            before.createdAt,
            targetHours(clock.respond, before.createdAt, clock.hours),
            clock.hours
          )
        : before.firstRespondedAt
          ? before.respondBy
          : null;
    patch.respondBy = respondBy;
    if (respondBy && respondBy > now) patch.respondNotice = null;
  }
  if (next.retarget || (!wasRunning && runs)) {
    resolveBy =
      clock?.resolve != null
        ? deadline(
            before.createdAt,
            targetHours(clock.resolve, before.createdAt, clock.hours) +
              pausedSeconds / 3600,
            clock.hours
          )
        : null;
    patch.resolveBy = resolveBy;
    if (next.retarget && resolveBy && resolveBy > now) {
      patch.resolveNotice = null;
    }
  }
  let { replySince, replyBy } = before;
  if (next.agentReplied || !runs) {
    replySince = null;
    replyBy = null;
  } else if (
    next.customerWrote &&
    before.firstRespondedAt &&
    !replySince &&
    clock?.reply != null
  ) {
    replySince = now;
  }
  if (replySince && clock?.reply != null) {
    if (replySince !== before.replySince || next.retarget) {
      replyBy = deadline(
        replySince,
        targetHours(clock.reply, replySince, clock.hours),
        clock.hours
      );
    }
  } else {
    replySince = null;
    replyBy = null;
  }
  if (replySince !== before.replySince) patch.replySince = replySince;
  if (replyBy !== before.replyBy) {
    patch.replyBy = replyBy;
    if (!replyBy || replyBy > now) patch.replyNotice = null;
  }
  const firstRespondedAt = next.firstRespondedAt ?? before.firstRespondedAt;
  patch.slaDueAt = runs
    ? dueAt(respondBy, resolveBy, firstRespondedAt, replyBy)
    : null;
  return patch;
}
