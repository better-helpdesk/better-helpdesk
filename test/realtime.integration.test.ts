import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { memoryRealtime, postgresRealtime, type RealtimeChange } from '../src';
import { ADMIN_ORIGIN, createHarness } from './harness';

const realtime = memoryRealtime();
const h = createHarness({ realtime });
const plain = createHarness();

beforeEach(async () => {
  await h.reset();
  await plain.reset();
});
afterAll(async () => {
  await h.close();
  await plain.close();
});

async function open(
  user: string,
  body: Record<string, unknown>,
  harness = h
): Promise<string> {
  const res = await harness.call('POST', 'widget/conversations', {
    user,
    body: { inbox: 'support', type: 'question', body: 'Hello there', ...body },
  });
  expect(res.status).toBe(201);
  return res.data.conversation.id;
}

/** Reads `path`'s event stream until `count` changes arrived or it went quiet. */
async function follow(path: string, user: string) {
  const controller = new AbortController();
  const request = new Request(`${ADMIN_ORIGIN}/api/helpdesk/${path}`, {
    headers: { 'x-test-user': user },
    signal: controller.signal,
  });
  // Weakly: a test that held the Request would hide a stream that lets go of it.
  const held = new WeakRef(request);
  const response = await h.support.handler(request);
  const changes: RealtimeChange[] = [];
  const reader = response.body
    ?.pipeThrough(new TextDecoderStream())
    .getReader();
  let buffer = '';
  const reading = (async () => {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += value;
      for (const match of buffer.matchAll(/^data: (.+)$/gm)) {
        changes.push(JSON.parse(match[1] as string));
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n\n') + 2);
    }
  })().catch(() => undefined);
  return {
    response,
    changes,
    held,
    async settle() {
      await new Promise(resolve => setTimeout(resolve, 20));
    },
    async stop() {
      controller.abort();
      await reading;
    },
  };
}

/** Runs the garbage collector until a finalizer has run, so collected objects' cleanups are done too. */
async function collectGarbage() {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  let finalized = false;
  const registry = new FinalizationRegistry(() => {
    finalized = true;
  });
  registry.register({}, null);
  for (let i = 0; i < 50 && !finalized; i++) {
    gc();
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await new Promise(resolve => setTimeout(resolve, 10));
}

describe('the kind of a conversation', () => {
  it('is a chat for a message and a ticket for a form with a subject', async () => {
    h.addUser('ada');
    const chat = await open('ada', {});
    const ticket = await open('ada', { type: 'bug', subject: 'Export broken' });

    const rows = await h.find('conversation');
    expect(rows.find(r => r.id === chat)?.kind).toBe('chat');
    expect(rows.find(r => r.id === ticket)?.kind).toBe('ticket');
    // The customer's view says which, as the server stored it.
    const session = await h.call('GET', 'widget/session', { user: 'ada' });
    expect(
      Object.fromEntries(
        session.data.conversations.map((c: { id: string; kind: string }) => [
          c.id,
          c.kind,
        ])
      )
    ).toEqual({ [chat]: 'chat', [ticket]: 'ticket' });
  });

  it('takes the kind the widget names over the guess', async () => {
    h.addUser('ada');
    const id = await open('ada', { kind: 'ticket' });

    expect((await h.findOne('conversation', { id }))?.kind).toBe('ticket');
  });

  it('refuses a kind it does not know', async () => {
    h.addUser('ada');
    const res = await h.call('POST', 'widget/conversations', {
      user: 'ada',
      body: { inbox: 'support', type: 'question', body: 'Hi', kind: 'call' },
    });

    expect(res.status).toBe(400);
    expect(await h.count('conversation')).toBe(0);
  });
});

describe('an agent typing', () => {
  it('shows to the customer until the reply lands', async () => {
    h.addUser('ada');
    h.addUser('sam', { isAgent: true });
    const id = await open('ada', {});
    const typing = async () =>
      (await h.call('GET', `widget/conversations/${id}`, { user: 'ada' })).data
        .conversation.typing;

    expect(await typing()).toBe(false);
    const ping = await h.call('POST', `agent/conversations/${id}/typing`, {
      user: 'sam',
      body: {},
    });
    expect(ping.status).toBe(200);
    expect(await typing()).toBe(true);

    await h.call('POST', `agent/conversations/${id}/messages`, {
      user: 'sam',
      body: { body: 'Looking now' },
    });
    expect(await typing()).toBe(false);
  });

  it('stays lit through an internal note', async () => {
    h.addUser('ada');
    h.addUser('sam', { isAgent: true });
    const id = await open('ada', {});
    await h.call('POST', `agent/conversations/${id}/typing`, {
      user: 'sam',
      body: {},
    });
    await h.call('POST', `agent/conversations/${id}/messages`, {
      user: 'sam',
      body: { body: 'Ask the platform team', internal: true },
    });

    expect(
      (await h.findOne('conversation', { id }))?.agentTypingUntil
    ).not.toBeNull();
  });

  it('is an agent route', async () => {
    h.addUser('ada');
    const id = await open('ada', {});
    const res = await h.call('POST', `agent/conversations/${id}/typing`, {
      user: 'ada',
      body: {},
    });

    expect(res.status).toBe(403);
    expect((await h.findOne('conversation', { id }))?.agentTypingUntil).toBe(
      null
    );
  });
});

describe('a customer typing', () => {
  it('shows to the agents until the message lands', async () => {
    h.addUser('ada');
    h.addUser('sam', { isAgent: true });
    const id = await open('ada', {});
    const typing = async () =>
      (await h.call('GET', `agent/conversations/${id}`, { user: 'sam' })).data
        .conversation.customerTyping;

    expect(await typing()).toBe(false);
    const ping = await h.call('POST', `widget/conversations/${id}/typing`, {
      user: 'ada',
      body: {},
    });
    expect(ping.status).toBe(200);
    expect(await typing()).toBe(true);

    await h.call('POST', `widget/conversations/${id}/messages`, {
      user: 'ada',
      body: { body: 'Still there?' },
    });
    expect(await typing()).toBe(false);
  });

  it('is refused to a customer who cannot see the conversation', async () => {
    h.addUser('ada');
    h.addUser('bob');
    const id = await open('ada', {});
    const res = await h.call('POST', `widget/conversations/${id}/typing`, {
      user: 'bob',
      body: {},
    });

    expect(res.status).toBe(404);
    expect((await h.findOne('conversation', { id }))?.customerTypingUntil).toBe(
      null
    );
  });
});

describe('event streams', () => {
  it('carries each side’s typing only to the other side', async () => {
    h.addUser('ada');
    h.addUser('sam', { isAgent: true });
    const id = await open('ada', {});
    const agents = await follow('agent/events', 'sam');
    const customer = await follow('widget/events', 'ada');

    await h.call('POST', `widget/conversations/${id}/typing`, {
      user: 'ada',
      body: {},
    });
    await h.call('POST', `agent/conversations/${id}/typing`, {
      user: 'sam',
      body: {},
    });
    await agents.settle();
    await agents.stop();
    await customer.stop();

    expect(agents.changes).toEqual([
      { conversationId: id, kind: 'typing', by: 'customer' },
    ]);
    expect(customer.changes).toEqual([{ conversationId: id, kind: 'typing' }]);
  });

  it('tells the customer about a reply and typing in their thread', async () => {
    h.addUser('ada');
    h.addUser('sam', { isAgent: true });
    const id = await open('ada', {});
    const stream = await follow('widget/events', 'ada');
    expect(stream.response.headers.get('content-type')).toMatch(
      /^text\/event-stream/
    );

    await h.call('POST', `agent/conversations/${id}/typing`, {
      user: 'sam',
      body: {},
    });
    await h.call('POST', `agent/conversations/${id}/messages`, {
      user: 'sam',
      body: { body: 'Looking now' },
    });
    await stream.settle();
    await stream.stop();

    expect(stream.changes).toEqual([
      { conversationId: id, kind: 'typing' },
      { conversationId: id, kind: 'message' },
      // The reply claimed the unassigned conversation for Sam.
      { conversationId: id, kind: 'conversation' },
    ]);
  });

  it('says nothing more to someone an agent removed, though the stream stays open', async () => {
    h.addUser('ada');
    h.addUser('sam', { isAgent: true });
    const id = await open('ada', {});
    const stream = await follow('widget/events', 'ada');
    const reply = (body: string) =>
      h.call('POST', `agent/conversations/${id}/messages`, {
        user: 'sam',
        body: { body },
      });
    await reply('Looking now');
    const { contactId } = (await h.findOne('conversation', { id })) as {
      contactId: string;
    };
    await h.call(
      'DELETE',
      `agent/conversations/${id}/participants/${contactId}`,
      { user: 'sam' }
    );
    await reply('Between us');
    await stream.settle();
    await stream.stop();

    expect(stream.changes).toEqual([
      { conversationId: id, kind: 'message' },
      { conversationId: id, kind: 'conversation' },
      // Their own removal, on which the widget closes the thread.
      { conversationId: id, kind: 'conversation' },
    ]);
  });

  it('keeps internal notes and other customers’ threads off a customer’s stream', async () => {
    h.addUser('ada');
    h.addUser('bob');
    h.addUser('sam', { isAgent: true });
    const own = await open('ada', {});
    const other = await open('bob', {});
    const stream = await follow('widget/events', 'ada');

    await h.call('POST', `agent/conversations/${own}/messages`, {
      user: 'sam',
      body: { body: 'Ask the platform team', internal: true },
    });
    await h.call('POST', `agent/conversations/${other}/messages`, {
      user: 'sam',
      body: { body: 'Hello Bob' },
    });
    await stream.settle();
    await stream.stop();

    expect(stream.changes).toEqual([]);
  });

  it('gives agents every change, notes included', async () => {
    h.addUser('ada');
    h.addUser('sam', { isAgent: true });
    const id = await open('ada', {});
    const stream = await follow('agent/events', 'sam');

    await h.call('POST', `agent/conversations/${id}/messages`, {
      user: 'sam',
      body: { body: 'Ask the platform team', internal: true },
    });
    await h.call('POST', `widget/conversations/${id}/messages`, {
      user: 'ada',
      body: { body: 'Any news?' },
    });
    await stream.settle();
    await stream.stop();

    expect(stream.changes).toEqual([
      { conversationId: id, kind: 'message', internal: true },
      { conversationId: id, kind: 'message' },
    ]);
  });

  it.each([
    ['widget/events', 'ada'],
    ['agent/events', 'sam'],
  ])(
    'holds the request behind %s, so the client leaving still ends it',
    async (path, user) => {
      h.addUser('ada');
      h.addUser('sam', { isAgent: true });
      await open('ada', {});
      const stream = await follow(path, user);
      // A Request passes the client's abort on only while it is alive.
      await collectGarbage();
      expect(stream.held.deref()).toBeDefined();

      const ended = await Promise.race([
        stream.stop().then(() => 'ended'),
        new Promise(resolve => setTimeout(() => resolve('still open'), 1000)),
      ]);
      expect(ended).toBe('ended');
    }
  );

  it('refuses a customer the agent stream and a stranger the widget stream', async () => {
    h.addUser('ada');

    expect((await h.call('GET', 'agent/events', { user: 'ada' })).status).toBe(
      403
    );
    expect((await h.call('GET', 'widget/events')).status).toBe(401);
  });

  it('is not there without a realtime adapter, and the clients are told so', async () => {
    plain.addUser('ada');
    plain.addUser('sam', { isAgent: true });

    expect(
      (await plain.call('GET', 'widget/events', { user: 'ada' })).status
    ).toBe(404);
    expect(
      (await plain.call('GET', 'agent/events', { user: 'sam' })).status
    ).toBe(404);
    expect(
      (await plain.call('GET', 'widget/session', { user: 'ada' })).data.realtime
    ).toBe(false);
    expect(
      (await h.call('GET', 'widget/session', { user: 'ada' })).data.realtime
    ).toBe(true);
  });
});

const onPostgres =
  (h.adapter as { family?: string }).family === 'postgres' && h.pool;

describe.skipIf(!onPostgres)('postgresRealtime', () => {
  it('carries a change from one process’s adapter to another’s subscriber', async () => {
    // The suite is skipped without a pool.
    const pool = h.pool!;
    const writer = postgresRealtime({ pool });
    const reader = postgresRealtime({ pool });
    const heard: RealtimeChange[] = [];
    const leave = reader.subscribe(change => heard.push(change));
    // LISTEN takes a connection first; a change published before it is not heard.
    await new Promise(resolve => setTimeout(resolve, 200));

    await writer.publish({ conversationId: 'c1', kind: 'typing' });

    await expect
      .poll(() => heard, { timeout: 5000 })
      .toEqual([{ conversationId: 'c1', kind: 'typing' }]);
    leave();
  });
});
