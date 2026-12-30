import { isDeepStrictEqual } from 'node:util';

import type { HelpdeskConfig, ResolvedConfig } from './config';
import type { Agent, Conversation, Message } from './db/store';
import { publishChange } from './realtime';

export type HelpdeskEvent =
  | {
      kind: 'conversation.created';
      conversation: Conversation;
      message: Message;
    }
  | {
      /** A share of a service-level target has passed, or the target was missed. */
      kind: 'sla.warning' | 'sla.breach';
      conversation: Conversation;
      target: 'response' | 'resolution' | 'reply';
      due: Date;
    }
  | {
      kind: 'message.created';
      conversation: Conversation;
      message: Message;
      internal: boolean;
    }
  | {
      /** An agent named teammates with `@`. */
      kind: 'agent.mentioned';
      conversation: Conversation;
      message: Message;
      author: Agent;
      agents: Agent[];
    }
  | {
      kind: 'conversation.updated';
      conversation: Conversation;
      before: Partial<Conversation>;
      agentId: string | null;
    };

export async function emit(config: HelpdeskConfig, event: HelpdeskEvent) {
  try {
    await config.onEvent?.(event);
  } catch (error) {
    console.error(`[helpdesk] onEvent ${event.kind} failed`, error);
  }
  // The message they are named in was published as one.
  if (event.kind === 'agent.mentioned') return;
  await publishChange(config.realtime, {
    conversationId: event.conversation.id,
    kind: event.kind === 'message.created' ? 'message' : 'conversation',
    ...(isInternal(event) && { internal: true }),
  });
}

/** What the customer's stream must not carry: a note, or a sign that the team is at work on a held reply. */
const isInternal = (event: HelpdeskEvent) =>
  event.kind === 'message.created'
    ? event.internal
    : event.kind === 'conversation.updated' &&
      event.agentId !== null &&
      event.conversation.heldUntil !== null;

/** What waits for a held reply is reported once it happens, not when an agent chose it. */
const HELD: (keyof Conversation)[] = [
  'heldUntil',
  'heldStatus',
  'heldStatusBy',
];

const TRACKED = [
  'status',
  'priority',
  'tier',
  'assigneeId',
  'type',
  'inbox',
  'title',
  'tags',
  'snoozedUntil',
  'rating',
] as const;

/** Records and reports the `patch` keys whose stored value changed. */
export async function emitUpdated(
  config: ResolvedConfig,
  old: Conversation,
  updated: Conversation | null,
  patch: Partial<Conversation>,
  agentId: string | null,
  by?: 'customer'
) {
  if (!updated) return;
  const keys = (Object.keys(patch) as (keyof Conversation)[]).filter(
    key => !HELD.includes(key)
  );
  const before = Object.fromEntries(
    keys
      .filter(key => !isDeepStrictEqual(old[key], updated[key]))
      .map(key => [key, old[key]])
  );
  if (Object.keys(before).length === 0) {
    if (HELD.some(key => !isDeepStrictEqual(old[key], updated[key]))) {
      await publishChange(config.realtime, {
        conversationId: updated.id,
        kind: 'conversation',
        internal: true,
      });
    }
    return;
  }
  await emit(config, {
    kind: 'conversation.updated',
    conversation: updated,
    before,
    agentId,
  });
  try {
    await config.store.recordEvents(
      TRACKED.filter(key => Object.hasOwn(before, key)).map(key => ({
        conversationId: updated.id,
        agentId,
        kind: key,
        data: {
          from: before[key] ?? null,
          to: updated[key] ?? null,
          ...(by && { by }),
        },
      }))
    );
  } catch (error) {
    console.error('[helpdesk] recording conversation events failed', error);
  }
}
