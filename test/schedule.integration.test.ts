import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { createHarness } from './harness';

const h = createHarness({
  sla: {
    tiers: {
      slow: {
        minResponseMinutes: 60,
        targets: { normal: { respond: 4 } },
      },
    },
  },
  tiers: ['slow', 'fast'],
  resolveTier: async ({ email }) =>
    email?.endsWith('@slow.test') ? 'slow' : 'fast',
});

const START = new Date('2026-10-20T10:00:00Z');
const HOUR = 60;
const DAY = 24 * HOUR;
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000);
const iso = (minutes: number) => at(minutes).toISOString();
const go = (minutes: number) => vi.setSystemTime(at(minutes));

beforeEach(async () => {
  await h.reset();
  vi.useFakeTimers({ toFake: ['Date'] });
  go(0);
  h.addUser('ada', { email: 'ada@slow.test' });
  h.addUser('fay', { email: 'fay@fast.test' });
  h.addUser('agent', { isAgent: true });
  h.addUser('colleague', { isAgent: true });
});
afterEach(() => vi.useRealTimers());
afterAll(() => h.close());

async function open(user = 'fay') {
  const res = await h.call('POST', 'widget/conversations', {
    user,
    body: { inbox: 'support', type: 'question', body: 'How do I export?' },
  });
  expect(res.status).toBe(201);
  const id = res.data.conversation.id as string;
  // The app's clock runs milliseconds ahead of the frozen one; the wait starts on the minute.
  await h.update('conversation', { id }, { waitingSince: new Date() });
  return id;
}
const agent = (method: string, path: string, body?: unknown, user = 'agent') =>
  h.call(method, `agent/${path}`, { user, body });
const post = (id: string, body: Record<string, unknown>) =>
  agent('POST', `conversations/${id}/messages`, body);
const reply = async (id: string, body: string, minutes?: number) => {
  const res = await post(id, {
    body,
    ...(minutes !== undefined && { deliverAt: iso(minutes) }),
  });
  expect(res.status).toBe(201);
  return res.data as { id: string; deliverAt: string | null };
};
const writes = (id: string, body: string, user = 'fay') =>
  h.call('POST', `widget/conversations/${id}/messages`, {
    user,
    body: { body },
  });
const row = async (id: string) =>
  (await h.findOne('conversation', { id })) as NonNullable<
    Awaited<ReturnType<typeof h.findOne<'conversation'>>>
  >;
const thread = async (id: string, user = 'fay') =>
  (await h.call('GET', `widget/conversations/${id}`, { user })).data;
const read = async (id: string, user = 'fay') =>
  (await thread(id, user)).messages.map((m: { body: string }) => m.body);
const detail = async (id: string) =>
  (await agent('GET', `conversations/${id}`)).data;
const listed = async (query: string) =>
  (await agent('GET', `conversations?${query}`)).data.conversations as {
    id: string;
    nextReplyAt: string | null;
  }[];
const change = (
  id: string,
  messageId: string,
  body: Record<string, unknown>,
  user = 'agent'
) => agent('PATCH', `conversations/${id}/messages/${messageId}`, body, user);

describe('scheduling a reply', () => {
  it('sends it at the time an agent chose, and shows the customer nothing before', async () => {
    const id = await open();
    const sent = await reply(id, 'Good morning.', 23 * HOUR);
    expect(sent.deliverAt).toBe(iso(23 * HOUR));

    go(23 * HOUR - 1);
    expect(await read(id)).toEqual(['How do I export?']);
    expect((await thread(id)).conversation.status).toBe('open');
    await h.support.runJobs();
    expect(h.emails.filter(e => e.kind === 'customer-reply')).toEqual([]);
    expect((await listed('status=scheduled')).map(c => c.id)).toEqual([id]);
    expect(await listed('status=open')).toEqual([]);

    go(23 * HOUR);
    const { messages, conversation } = await thread(id);
    expect(messages.at(-1)).toMatchObject({
      body: 'Good morning.',
      createdAt: iso(23 * HOUR),
    });
    expect(conversation.status).toBe('pending');
    expect(await row(id)).toMatchObject({
      heldUntil: null,
      heldStatus: null,
      waitingSince: null,
      firstRespondedAt: at(23 * HOUR),
    });
    expect(await h.findOne('message', { id: sent.id })).toMatchObject({
      internal: false,
      deliverAt: null,
      timeChosen: null,
    });
  });

  it('mails it once it has arrived, when the jobs run', async () => {
    const id = await open();
    await reply(id, 'Good morning.', DAY);
    go(DAY);
    expect(await h.support.runJobs()).toMatchObject({ delivered: 1 });
    go(DAY + 3);
    await h.support.runJobs();
    await h.support.runJobs();
    expect(
      h.emails.filter(e => e.kind === 'customer-reply').map(e => e.to)
    ).toEqual(['fay@fast.test']);
  });

  it('never sends it sooner than the least wait allows', async () => {
    const id = await open('ada');
    go(10);
    const early = await reply(id, 'Too soon', 30);
    expect(early.deliverAt).toBe(iso(HOUR));
    // It waits for the least wait like any other, so the next one follows it.
    const next = await reply(id, 'After it');
    expect(Date.parse(next.deliverAt as string)).toBe(+at(HOUR) + 1);
    const later = await reply(id, 'Tomorrow', DAY);
    expect(later.deliverAt).toBe(iso(DAY));
  });

  it('leaves a resolved conversation resolved when it arrives', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    await reply(id, 'Did that work?', 2 * DAY);
    expect((await row(id)).status).toBe('resolved');
    go(2 * DAY);
    expect(await read(id)).toEqual([
      'How do I export?',
      'Under Settings.',
      'Did that work?',
    ]);
    expect((await row(id)).status).toBe('resolved');
  });

  it('sends it although the customer wrote in the meantime, who then still waits', async () => {
    const id = await open();
    await reply(id, 'Good morning.', DAY);
    go(HOUR);
    await writes(id, 'Any news?');
    expect((await listed('status=open')).map(c => c.id)).toEqual([id]);
    go(DAY);
    expect(await read(id)).toEqual([
      'How do I export?',
      'Any news?',
      'Good morning.',
    ]);
    const after = await row(id);
    expect(after.status).toBe('open');
    expect(after.waitingSince?.getTime()).toBeGreaterThanOrEqual(+at(HOUR));
  });

  it('sends it in the name of an agent who has left the team since', async () => {
    const id = await open();
    await reply(id, 'Good morning.', DAY);
    await h.support.removeAgent('agent');
    go(DAY);
    expect(await h.support.runJobs()).toMatchObject({ delivered: 1 });
    expect((await thread(id)).messages.at(-1)).toMatchObject({
      body: 'Good morning.',
      name: 'agent',
      createdAt: iso(DAY),
    });
  });

  it('refuses a time that is past, too far away or on a note', async () => {
    const id = await open();
    for (const body of [
      { body: 'Late', deliverAt: iso(-1) },
      { body: 'A typo', deliverAt: iso(367 * DAY) },
      { body: 'No zone', deliverAt: '2026-10-21T09:00:00' },
      { body: 'A note', internal: true, deliverAt: iso(DAY) },
    ]) {
      expect((await post(id, body)).status).toBe(400);
    }
    expect(await read(id)).toEqual(['How do I export?']);
    expect((await detail(id)).messages).toHaveLength(1);
  });
});

describe('writing while a reply is scheduled', () => {
  it('sends the next one at once, and says so beforehand', async () => {
    const id = await open();
    await reply(id, 'On Thursday', 2 * DAY);
    go(5);
    expect((await detail(id)).conversation.nextReplyAt).toBeNull();
    expect((await listed('status=scheduled'))[0]?.nextReplyAt).toBeNull();

    expect((await reply(id, 'Under Settings.')).deliverAt).toBeNull();
    expect(await read(id)).toEqual(['How do I export?', 'Under Settings.']);
    expect((await thread(id)).conversation.status).toBe('pending');
    expect(await row(id)).toMatchObject({
      waitingSince: null,
      heldUntil: at(2 * DAY),
    });

    go(2 * DAY);
    expect(await read(id)).toEqual([
      'How do I export?',
      'Under Settings.',
      'On Thursday',
    ]);
  });

  it('does not open the conversation again for a message that was answered', async () => {
    const id = await open();
    await reply(id, 'On Thursday', 2 * DAY);
    go(5);
    await writes(id, 'It is urgent.');
    expect((await listed('status=open')).map(c => c.id)).toEqual([id]);
    go(10);
    await reply(id, 'Under Settings.');
    expect(await listed('status=open')).toEqual([]);
    expect((await row(id)).heldStatus).toBe('pending');
    go(2 * DAY);
    await h.support.runJobs();
    expect(await row(id)).toMatchObject({
      status: 'pending',
      waitingSince: null,
    });
  });

  it('holds the next one for the least wait alone', async () => {
    const id = await open('ada');
    await reply(id, 'On Thursday', 2 * DAY);
    go(10);
    expect((await detail(id)).conversation.nextReplyAt).toBe(iso(HOUR));
    expect((await listed('status=scheduled'))[0]?.nextReplyAt).toBe(iso(HOUR));
    expect((await reply(id, 'First')).deliverAt).toBe(iso(HOUR));
    expect((await row(id)).heldUntil).toEqual(at(HOUR));
    const second = await reply(id, 'Second');
    expect(Date.parse(second.deliverAt as string)).toBe(+at(HOUR) + 1);
    expect((await listed('status=scheduled'))[0]?.nextReplyAt).toBe(
      new Date(+at(HOUR) + 2).toISOString()
    );

    go(HOUR + 1);
    expect(await read(id, 'ada')).toEqual([
      'How do I export?',
      'First',
      'Second',
    ]);
    expect(await row(id)).toMatchObject({
      status: 'pending',
      heldUntil: at(2 * DAY),
      heldStatus: 'pending',
    });
  });

  it('shows the customer that an agent types', async () => {
    const id = await open();
    await reply(id, 'On Thursday', 2 * DAY);
    await agent('POST', `conversations/${id}/typing`, {});
    expect((await thread(id)).conversation.typing).toBe(true);
  });

  it('delivers several at the time of each', async () => {
    const id = await open();
    await reply(id, 'Second', 2 * DAY);
    await reply(id, 'First', DAY);
    expect((await row(id)).heldUntil).toEqual(at(DAY));
    go(DAY);
    expect(await read(id)).toEqual(['How do I export?', 'First']);
    expect((await row(id)).heldUntil).toEqual(at(2 * DAY));
    go(2 * DAY);
    expect(await read(id)).toEqual(['How do I export?', 'First', 'Second']);
  });
});

describe('sending a scheduled reply now', () => {
  const now = (id: string, messageId: string) =>
    agent('POST', `conversations/${id}/messages/${messageId}/send`, {});

  it('sends that one alone', async () => {
    const id = await open();
    await reply(id, 'Tomorrow', DAY);
    const last = await reply(id, 'On Thursday', 2 * DAY);
    go(5);
    expect((await now(id, last.id)).status).toBe(200);
    expect(await read(id)).toEqual(['How do I export?', 'On Thursday']);
    expect(await row(id)).toMatchObject({
      status: 'pending',
      waitingSince: null,
      heldUntil: at(DAY),
    });
  });

  it('takes along those held for the least wait before it, and none with a time', async () => {
    const id = await open('ada');
    await reply(id, 'Soon', 70);
    await reply(id, 'First');
    const second = await reply(id, 'Second');
    go(5);
    await now(id, second.id);
    expect(await read(id, 'ada')).toEqual([
      'How do I export?',
      'First',
      'Second',
    ]);
    expect((await row(id)).heldUntil).toEqual(at(70));
  });
});

describe('changing the time', () => {
  it('is open to every agent, and leaves the text to its author', async () => {
    const id = await open();
    const sent = await reply(id, 'Good morning.', DAY);
    const res = await change(
      id,
      sent.id,
      { deliverAt: iso(2 * DAY) },
      'colleague'
    );
    expect(res).toMatchObject({
      status: 200,
      data: { ok: true, deliverAt: iso(2 * DAY) },
    });
    expect((await row(id)).heldUntil).toEqual(at(2 * DAY));
    const { events, messages } = await detail(id);
    expect(events.at(-1)).toMatchObject({
      kind: 'reply.rescheduled',
      data: { to: iso(2 * DAY) },
    });
    expect(messages.at(-1).body).toBe('Good morning.');

    const both = await change(
      id,
      sent.id,
      { body: 'Mine', deliverAt: iso(3 * DAY) },
      'colleague'
    );
    expect(both.status).toBe(403);
    expect((await row(id)).heldUntil).toEqual(at(2 * DAY));

    go(DAY);
    expect(await read(id)).toEqual(['How do I export?']);
    go(2 * DAY);
    expect(await read(id)).toEqual(['How do I export?', 'Good morning.']);
  });

  it('does not answer what the customer wrote since, as rewriting does', async () => {
    const id = await open();
    const sent = await reply(id, 'Good morning.', DAY);
    go(5);
    await writes(id, 'Any news?');
    await change(id, sent.id, { deliverAt: iso(2 * DAY) });
    expect((await row(id)).heldStatus).toBe('open');
    await change(id, sent.id, { body: 'It is on its way.' });
    expect((await row(id)).heldStatus).toBe('pending');
  });

  it('gives a reply held for the least wait a time of its own, and no sooner one', async () => {
    const id = await open('ada');
    go(5);
    const sent = await reply(id, 'Under Settings.');
    expect(sent.deliverAt).toBe(iso(HOUR));
    expect(
      (await change(id, sent.id, { deliverAt: iso(30) })).data.deliverAt
    ).toBe(iso(HOUR));
    await change(id, sent.id, { deliverAt: iso(DAY) });
    // It no longer holds back the next one.
    expect((await reply(id, 'Sooner')).deliverAt).toBe(iso(HOUR));
    expect((await row(id)).heldUntil).toEqual(at(HOUR));
  });

  it('refuses a past time, nothing at all, and a reply that is out', async () => {
    const id = await open();
    const sent = await reply(id, 'Good morning.', DAY);
    expect((await change(id, sent.id, { deliverAt: iso(-1) })).status).toBe(
      400
    );
    expect((await change(id, sent.id, {})).status).toBe(400);
    go(DAY);
    expect(
      (await change(id, sent.id, { deliverAt: iso(2 * DAY) })).status
    ).toBe(409);
    expect(await read(id)).toEqual(['How do I export?', 'Good morning.']);
  });
});

describe('deleting a scheduled reply', () => {
  const remove = (id: string, messageId: string) =>
    agent('DELETE', `conversations/${id}/messages/${messageId}`);

  it('has the team answer again when nothing else did', async () => {
    const id = await open();
    const sent = await reply(id, 'Good morning.', DAY);
    await remove(id, sent.id);
    expect(await row(id)).toMatchObject({ status: 'open', heldUntil: null });
  });

  it('leaves an answered conversation as it is', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    const sent = await reply(id, 'Did that work?', DAY);
    await remove(id, sent.id);
    expect(await row(id)).toMatchObject({
      status: 'pending',
      heldUntil: null,
      heldStatus: null,
    });
  });

  it('resolves one that was to be resolved with it', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    const sent = await reply(id, 'Did that work?', DAY);
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    expect((await row(id)).status).toBe('pending');
    go(5);
    await remove(id, sent.id);
    expect(await row(id)).toMatchObject({
      status: 'resolved',
      resolvedAt: expect.any(Date),
      heldStatus: null,
    });
  });
});
