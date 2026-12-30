import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import {
  type HelpdeskEvent,
  memoryRealtime,
  type RealtimeChange,
} from '../src';
import { createHarness } from './harness';

const events: HelpdeskEvent[] = [];
const changes: RealtimeChange[] = [];
const prompts: string[] = [];
const realtime = memoryRealtime();
realtime.subscribe(change => changes.push(change));
const h = createHarness({
  realtime,
  sla: {
    tiers: {
      slow: {
        minResponseMinutes: 60,
        targets: { normal: { respond: 4, resolve: 24, reply: 4 } },
      },
      fast: { targets: { normal: { respond: 1 } } },
    },
  },
  resolveTier: async ({ email }) =>
    email?.endsWith('@slow.test') ? 'slow' : 'fast',
  async onEvent(event) {
    events.push(event);
  },
  ai: {
    async generate({ prompt, schema }) {
      prompts.push(prompt);
      return schema.parse({ reply: 'Draft' });
    },
  },
});

const START = new Date('2026-10-20T10:00:00Z');
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000);
const go = (minutes: number) => vi.setSystemTime(at(minutes));

beforeEach(async () => {
  await h.reset();
  events.length = 0;
  changes.length = 0;
  prompts.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  go(0);
  h.addUser('ada', { email: 'ada@slow.test' });
  h.addUser('fay', { email: 'fay@fast.test' });
  h.addUser('agent', { isAgent: true });
  h.addUser('colleague', { isAgent: true });
});
afterEach(() => vi.useRealTimers());
afterAll(() => h.close());

async function open(user = 'ada') {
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
const reply = async (id: string, body: string, rest = {}) =>
  (await agent('POST', `conversations/${id}/messages`, { body, ...rest })).data;
const writes = (id: string, body: string, user = 'ada') =>
  h.call('POST', `widget/conversations/${id}/messages`, {
    user,
    body: { body },
  });
const row = async (id: string) =>
  (await h.findOne('conversation', { id })) as NonNullable<
    Awaited<ReturnType<typeof h.findOne<'conversation'>>>
  >;
const thread = async (id: string, user = 'ada') =>
  (await h.call('GET', `widget/conversations/${id}`, { user })).data;
const session = async (user = 'ada') =>
  (await h.call('GET', 'widget/session', { user })).data.conversations;
const detail = async (id: string) =>
  (await agent('GET', `conversations/${id}`)).data;
const listed = async (query: string) =>
  (await agent('GET', `conversations?${query}`)).data.conversations.map(
    (c: { id: string }) => c.id
  );
const kinds = async (id: string) =>
  (await detail(id)).events.map((e: { kind: string }) => e.kind);
/** What the customer's event stream would have carried. */
const heard = () => changes.filter(c => !c.internal && c.by !== 'customer');

describe('holding a reply', () => {
  it('counts the wait from when the customer began to wait, not from the reply', async () => {
    const early = await open();
    go(8);
    expect((await reply(early, 'Under Settings.')).deliverAt).toBe(
      at(60).toISOString()
    );
    const late = await open();
    go(8 + 120);
    expect((await reply(late, 'Under Settings.')).deliverAt).toBeNull();
    expect((await thread(late)).messages).toHaveLength(2);
  });

  it('shows the customer nothing of it, on any route or stream, until it is delivered', async () => {
    const id = await open();
    const before = [await session(), await thread(id)];
    changes.length = 0;
    go(8);
    const upload = await agent('POST', `conversations/${id}/attachments`, {
      filename: 'steps.png',
      contentType: 'image/png',
      size: 10,
    });
    const file = (await h.findOne('attachment', { id: upload.data.id })) as {
      key: string;
    };
    h.objects.set(file.key, new Uint8Array(10));
    await agent('POST', `conversations/${id}/typing`, {});
    const { id: message } = await reply(id, 'Under Settings.', {
      attachments: [upload.data.id],
    });
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    await agent('PATCH', `conversations/${id}/messages/${message}`, {
      body: 'Under Settings, Export.',
    });

    expect([await session(), await thread(id)]).toEqual(before);
    expect(
      (
        await h.call(
          'GET',
          `widget/conversations/${id}/attachments/${upload.data.id}`,
          { user: 'ada' }
        )
      ).status
    ).toBe(404);
    expect(heard()).toEqual([]);
    await h.runDueJobs();
    expect(h.emails.filter(e => e.kind.startsWith('customer'))).toEqual([]);
    expect(events.filter(e => e.kind === 'message.created')).toEqual([]);
    expect((await row(id)).firstRespondedAt).toBeNull();

    go(60);
    const { conversation, messages, attachments } = await thread(id);
    expect(messages.at(-1)).toMatchObject({
      author: 'agent',
      body: 'Under Settings, Export.',
      createdAt: at(60).toISOString(),
    });
    expect(attachments).toHaveLength(1);
    expect(conversation.status).toBe('resolved');
  });

  it('shows it to agents at once, with the time it arrives and where that leaves a next one', async () => {
    const id = await open();
    go(8);
    expect((await detail(id)).conversation.nextReplyAt).toBe(
      at(60).toISOString()
    );
    await reply(id, 'Under Settings.');
    await agent('POST', `conversations/${id}/messages`, {
      body: 'Checked with the team.',
      internal: true,
    });
    const { conversation, messages } = await detail(id);
    // The note was written later but is there already; the reply is still to come.
    expect(
      messages.map((m: { body: string; deliverAt: string | null }) => [
        m.body,
        m.deliverAt,
      ])
    ).toEqual([
      ['How do I export?', null],
      ['Checked with the team.', null],
      ['Under Settings.', at(60).toISOString()],
    ]);
    expect(conversation).toMatchObject({
      heldUntil: at(60).toISOString(),
      heldStatus: 'pending',
      status: 'open',
      nextReplyAt: new Date(at(60).getTime() + 1).toISOString(),
    });
  });

  it('never holds a note, or a reply on a tier without a least wait', async () => {
    const slow = await open();
    const note = await reply(slow, 'Looks like #12.', { internal: true });
    expect(note.deliverAt).toBeNull();
    const fast = await open('fay');
    expect((await reply(fast, 'Under Settings.')).deliverAt).toBeNull();
    expect((await thread(fast, 'fay')).messages).toHaveLength(2);
    expect(await listed('status=scheduled')).toEqual([]);
  });

  it('holds a second reply at least as long as the first, also once the tier has no wait', async () => {
    const id = await open();
    go(8);
    const first = await reply(id, 'First');
    await agent('PATCH', `conversations/${id}`, { tier: 'fast' });
    const second = await reply(id, 'Second');
    expect(Date.parse(second.deliverAt)).toBeGreaterThan(
      Date.parse(first.deliverAt)
    );
    go(61);
    expect(
      (await thread(id)).messages.map((m: { body: string }) => m.body)
    ).toEqual(['How do I export?', 'First', 'Second']);
  });

  it('keeps it out of what the AI reads', async () => {
    const id = await open();
    await reply(id, 'Our secret plan.');
    await agent('POST', `conversations/${id}/draft`, {});
    expect(prompts.join()).not.toContain('secret plan');
  });

  it('holds one written after the conversation was resolved unanswered, and leaves it resolved', async () => {
    const id = await open();
    const asked = (await row(id)).lastMessageAt.getTime();
    go(5);
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    const { resolvedAt } = await row(id);
    expect(resolvedAt).not.toBeNull();
    const arrives = new Date(asked + 60 * 60_000).toISOString();
    expect((await detail(id)).conversation.nextReplyAt).toBe(arrives);
    await agent('POST', `conversations/${id}/typing`);
    expect((await thread(id)).conversation.typing).toBe(false);

    expect((await reply(id, 'Under Settings.')).deliverAt).toBe(arrives);
    expect((await thread(id)).messages).toHaveLength(1);
    go(62);
    expect((await thread(id)).messages.at(-1).body).toBe('Under Settings.');
    expect(await row(id)).toMatchObject({
      status: 'resolved',
      resolvedAt,
      heldUntil: null,
      heldStatus: null,
    });
    // Answered now, so what follows is an afterthought.
    expect((await reply(id, 'Anything else?')).deliverAt).toBeNull();
  });

  it('does not hold for a customer nobody keeps waiting', async () => {
    const id = await open();
    go(61);
    await reply(id, 'Under Settings.');
    go(62);
    expect((await reply(id, 'One more thing.')).deliverAt).toBeNull();
  });
});

describe('delivering a held reply', () => {
  const ways = {
    'the jobs run': async () => {
      await h.support.runJobs();
    },
    'a customer looking, with the jobs run late': async (id: string) => {
      await thread(id);
    },
    'an agent looking': async (id: string) => {
      await detail(id);
    },
    "the customer's list": async () => {
      await session();
    },
    'the inbox': async () => {
      await listed('');
    },
  };
  it.each(Object.entries(ways))(
    'leaves the same conversation behind when it is %s that delivers it',
    async (_, deliver) => {
      const id = await open();
      go(8);
      await reply(id, 'Under Settings.');
      changes.length = 0;
      go(75);
      await deliver(id);
      expect(await row(id)).toMatchObject({
        status: 'pending',
        waitingSince: null,
        firstRespondedAt: at(60),
        lastMessageAt: at(60),
        heldUntil: null,
        heldStatus: null,
        slaDueAt: null,
      });
      expect(await h.find('message', { authorType: 'agent' })).toMatchObject([
        { internal: false, deliverAt: null, createdAt: at(60) },
      ]);
      expect((await session())[0]).toMatchObject({
        status: 'pending',
        unread: true,
        preview: 'Under Settings.',
      });
      expect(events.filter(e => e.kind === 'message.created')).toMatchObject([
        { internal: false, conversation: { id, status: 'pending' } },
      ]);
      expect(heard()).toContainEqual({ conversationId: id, kind: 'message' });
    }
  );

  it('mails it once, two minutes after it arrived, also when two runs deliver at once', async () => {
    const id = await open();
    go(8);
    await reply(id, 'Under Settings.');
    go(60);
    const reports = await Promise.all([
      h.support.runJobs(),
      h.support.runJobs(),
    ]);
    expect(reports.reduce((sum, r) => sum + r.delivered, 0)).toBe(1);
    const mail = () => h.emails.filter(e => e.kind === 'customer-reply');
    expect(mail()).toEqual([]);
    go(63);
    await h.support.runJobs();
    await h.support.runJobs();
    expect(mail()).toMatchObject([
      { to: 'ada@slow.test', body: 'Under Settings.' },
    ]);
    expect(events.filter(e => e.kind === 'message.created')).toHaveLength(1);
  });

  it('does not mail one the customer read when it arrived', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    go(60);
    await h.call('POST', `widget/conversations/${id}/seen`, {
      user: 'ada',
      body: {},
    });
    go(70);
    await h.support.runJobs();
    expect(h.emails.filter(e => e.kind === 'customer-reply')).toEqual([]);
  });

  it('mails one that arrived after the customer loaded the thread they read', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    const { conversation } = await thread(id);
    go(60);
    const seen = (until?: string) =>
      h.call('POST', `widget/conversations/${id}/seen`, {
        user: 'ada',
        body: { until },
      });
    expect((await seen(conversation.lastMessageAt)).status).toBe(200);
    expect(await session()).toMatchObject([{ unread: true }]);
    go(70);
    await h.support.runJobs();
    expect(h.emails.filter(e => e.kind === 'customer-reply')).toHaveLength(1);
    // Another tab with the older thread does not make it unread again.
    await seen((await thread(id)).conversation.lastMessageAt);
    await seen(conversation.lastMessageAt);
    expect(await session()).toMatchObject([{ unread: false }]);
    expect((await seen('yesterday')).status).toBe(400);
  });

  it('sends a held reply now with those before it, in their order', async () => {
    const id = await open();
    go(8);
    await reply(id, 'First');
    const second = await reply(id, 'Second');
    await reply(id, 'Third');
    go(10);
    const sent = await agent(
      'POST',
      `conversations/${id}/messages/${second.id}/send`,
      {},
      'colleague'
    );
    expect(sent.status).toBe(200);
    const { messages, conversation } = await thread(id);
    expect(messages.map((m: { body: string }) => m.body)).toEqual([
      'How do I export?',
      'First',
      'Second',
    ]);
    expect(Date.parse(messages[2].createdAt)).toBeGreaterThan(
      Date.parse(messages[1].createdAt)
    );
    expect(conversation.status).toBe('pending');
    expect((await row(id)).heldUntil?.getTime()).toBeGreaterThan(
      at(60).getTime()
    );
    expect(await kinds(id)).toContain('reply.sent-now');
  });

  it('refuses to send, edit or delete what is due, delivered, a note or on another conversation', async () => {
    const id = await open();
    const other = await open();
    const held = await reply(id, 'Under Settings.');
    const note = await reply(id, 'A note', { internal: true });
    const elsewhere = await reply(other, 'Elsewhere');
    const attempts = (message: string) =>
      Promise.all([
        agent('POST', `conversations/${id}/messages/${message}/send`, {}),
        agent('PATCH', `conversations/${id}/messages/${message}`, {
          body: 'Changed',
        }),
        agent('DELETE', `conversations/${id}/messages/${message}`),
      ]).then(all => all.map(r => r.status));
    expect(await attempts(note.id)).toEqual([409, 409, 409]);
    expect(await attempts(elsewhere.id)).toEqual([404, 404, 404]);
    expect(await attempts('00000000-0000-4000-8000-000000000000')).toEqual([
      404, 404, 404,
    ]);
    // Due, and nobody has looked yet.
    go(60);
    expect(await attempts(held.id)).toEqual([409, 409, 409]);
    expect((await h.findOne('message', { id: held.id }))?.body).toBe(
      'Under Settings.'
    );
  });
});

describe('changing a held reply', () => {
  it('lets its author rewrite it, and nobody else', async () => {
    const id = await open();
    const { id: message } = await reply(id, 'Under Setings.');
    const path = `conversations/${id}/messages/${message}`;
    expect(
      (await agent('PATCH', path, { body: 'Mine' }, 'colleague')).status
    ).toBe(403);
    expect(
      (await agent('PATCH', path, { body: 'Under Settings.' })).status
    ).toBe(200);
    go(60);
    expect((await thread(id)).messages.at(-1).body).toBe('Under Settings.');
    expect(await kinds(id)).toContain('reply.edited');
  });

  it('answers what the customer wrote meanwhile, once its author rewrote it', async () => {
    const id = await open();
    go(8);
    const first = await reply(id, 'Under Settings.');
    const second = await reply(id, 'Anything else?');
    go(20);
    await writes(id, 'And as PDF?');
    expect(await listed('status=open')).toEqual([id]);
    go(25);
    await agent('PATCH', `conversations/${id}/messages/${first.id}`, {
      body: 'Under Settings, as PDF too.',
    });
    expect(await listed('status=open')).toEqual([]);
    // The later one was written before the question, and changes nothing about it.
    await agent('DELETE', `conversations/${id}/messages/${second.id}`);
    expect(await listed('status=open')).toEqual([]);
    go(61);
    await h.support.runJobs();
    expect(await row(id)).toMatchObject({
      status: 'pending',
      waitingSince: null,
    });
  });

  it('keeps a status an agent chose when its author rewrites it', async () => {
    const id = await open();
    const { id: message } = await reply(id, 'Under Setings.');
    await agent('PATCH', `conversations/${id}`, { status: 'open' });
    await agent('PATCH', `conversations/${id}/messages/${message}`, {
      body: 'Under Settings.',
    });
    expect(await row(id)).toMatchObject({ heldStatus: 'open' });
  });

  it('lets any agent delete it, with its files, and has the team answer again', async () => {
    const id = await open();
    const upload = await agent('POST', `conversations/${id}/attachments`, {
      filename: 'steps.png',
      contentType: 'image/png',
      size: 10,
    });
    const file = await h.findOne('attachment', { id: upload.data.id });
    h.objects.set(file?.key ?? '', new Uint8Array(10));
    const { id: message } = await reply(id, 'Wrong answer', {
      attachments: [upload.data.id],
    });
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    expect(await listed('status=open')).toEqual([]);

    const gone = await agent(
      'DELETE',
      `conversations/${id}/messages/${message}`,
      undefined,
      'colleague'
    );
    expect(gone.status).toBe(200);
    expect(await row(id)).toMatchObject({
      status: 'open',
      waitingSince: at(0),
      heldUntil: null,
      heldStatus: null,
      heldStatusBy: null,
    });
    expect(await listed('status=open')).toEqual([id]);
    expect(await kinds(id)).toContain('reply.deleted');
    await h.runDueJobs();
    expect(h.objects.size).toBe(0);
    go(61);
    expect((await thread(id)).messages).toHaveLength(1);
  });

  it('keeps the conversation scheduled while another reply is held', async () => {
    const id = await open();
    const first = await reply(id, 'First');
    const second = await reply(id, 'Second');
    await agent('DELETE', `conversations/${id}/messages/${first.id}`);
    expect(await row(id)).toMatchObject({
      heldUntil: new Date(second.deliverAt),
      heldStatus: 'pending',
    });
  });

  it('has the team answer what only the deleted one answered', async () => {
    const id = await open();
    go(8);
    await reply(id, 'Under Settings.');
    go(20);
    await writes(id, 'And as PDF?');
    const asked = (await row(id)).lastMessageAt;
    go(25);
    const second = await reply(id, 'PDF comes next month.');
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    await agent('DELETE', `conversations/${id}/messages/${second.id}`);
    expect(await listed('status=open')).toEqual([id]);
    go(61);
    await h.support.runJobs();
    expect(await row(id)).toMatchObject({
      status: 'open',
      waitingSince: asked,
      resolvedAt: null,
      heldUntil: null,
    });
  });

  it('leaves alone a customer an earlier reply already answered', async () => {
    const id = await open();
    const first = await reply(id, 'Under Settings.');
    const second = await reply(id, 'Anything else?');
    await agent('POST', `conversations/${id}/messages/${first.id}/send`, {});
    await agent('DELETE', `conversations/${id}/messages/${second.id}`);
    expect(await row(id)).toMatchObject({
      status: 'pending',
      waitingSince: null,
      heldUntil: null,
      heldStatus: null,
    });
  });
});

describe('the conversation while a reply is held', () => {
  it('is listed by when its reply arrives, and says where a next one would land', async () => {
    const later = await open();
    go(10);
    const sooner = await open('fay');
    await h.update('conversation', { id: sooner }, { tier: 'slow' });
    await h.update('conversation', { id: later }, { waitingSince: at(5) });
    await h.update('conversation', { id: sooner }, { waitingSince: at(2) });
    await reply(later, 'Under Settings.');
    await reply(sooner, 'Under Settings.');
    expect(await listed('status=scheduled')).toEqual([sooner, later]);
    const { conversations } = (
      await agent('GET', 'conversations?status=scheduled')
    ).data;
    expect(
      conversations.map((c: { nextReplyAt: string }) => c.nextReplyAt)
    ).toEqual([
      new Date(at(62).getTime() + 1).toISOString(),
      new Date(at(65).getTime() + 1).toISOString(),
    ]);
  });

  it('has the customer wait on what they wrote between two replies when the first goes early', async () => {
    const id = await open();
    const first = await reply(id, 'Under Settings.');
    go(5);
    await writes(id, 'And as PDF?');
    const asked = (await row(id)).lastMessageAt;
    go(6);
    await reply(id, 'PDF comes next month.');
    await agent('POST', `conversations/${id}/messages/${first.id}/send`, {});
    expect(await row(id)).toMatchObject({
      status: 'open',
      waitingSince: asked,
      heldStatus: 'pending',
    });
  });

  it('reports a status the host set meanwhile once it comes true', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    await h.support.changeConversation(id, { status: 'resolved' });
    go(60);
    events.length = 0;
    await h.support.runJobs();
    expect((await row(id)).status).toBe('resolved');
    expect(events.map(e => e.kind)).toEqual([
      'message.created',
      'conversation.updated',
    ]);
    expect(await kinds(id)).toContain('status');
  });

  it('reports that the host set it to waiting for the customer after they wrote again', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    go(10);
    await writes(id, 'And as PDF?');
    await h.support.changeConversation(id, { status: 'pending' });
    go(60);
    events.length = 0;
    await h.support.runJobs();
    expect((await row(id)).status).toBe('pending');
    expect(events).toMatchObject([
      { kind: 'message.created' },
      { kind: 'conversation.updated', before: { status: 'open' } },
    ]);
    expect(await kinds(id)).toContain('status');
  });

  it('keeps the customer waiting when their message carries an earlier time than the reply', async () => {
    const id = await open();
    go(10);
    await reply(id, 'Under Settings.');
    // Another server of the same app, whose clock runs behind.
    go(9);
    await writes(id, 'And as PDF?');
    // The agents' warning goes by the times.
    const written = Object.fromEntries(
      (await detail(id)).messages.map(
        (m: { body: string; createdAt: string }) => [m.body, m.createdAt]
      )
    );
    expect(Date.parse(written['And as PDF?'])).toBeGreaterThan(
      Date.parse(written['Under Settings.'])
    );
    go(60);
    await h.support.runJobs();
    const stored = await row(id);
    expect(stored.status).toBe('open');
    expect(stored.waitingSince).not.toBeNull();
  });

  it('answers a message that carries a later time than the reply written or rewritten after it', async () => {
    const id = await open();
    go(10);
    await writes(id, 'And as PDF?');
    go(9);
    const { id: message } = await reply(id, 'Under Settings.');
    go(12);
    await writes(id, 'Anyone?');
    go(11);
    await agent('PATCH', `conversations/${id}/messages/${message}`, {
      body: 'Under Settings, also as PDF.',
    });
    go(60);
    await h.support.runJobs();
    expect(await row(id)).toMatchObject({
      status: 'pending',
      waitingSince: null,
    });
  });

  it('leaves the open queue for the Scheduled view, with a count, and comes back when the customer writes', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    const counts = async () => (await agent('GET', 'views')).data.counts;
    expect(await listed('status=scheduled')).toEqual([id]);
    expect(await listed('status=open')).toEqual([]);
    expect(await listed('status=pending')).toEqual([id]);
    expect(await counts()).toMatchObject({ scheduled: 1, all: 0 });
    await writes(id, 'And as PDF?');
    expect(await listed('status=scheduled')).toEqual([id]);
    expect(await listed('status=open')).toEqual([id]);
    expect(await counts()).toMatchObject({ scheduled: 1, all: 1 });
  });

  it('is open again, with the customer waiting since their new message, once the reply arrives', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    go(20);
    await writes(id, 'And as PDF?');
    go(60);
    await h.support.runJobs();
    const stored = await row(id);
    expect(stored).toMatchObject({
      status: 'open',
      firstRespondedAt: at(60),
      heldStatus: null,
    });
    const [, , second] = await h.find(
      'message',
      {},
      {
        orderBy: { createdAt: 'asc' },
      }
    );
    const [asked] = await h.find('message', { body: 'And as PDF?' });
    expect(second?.body).toBe('Under Settings.');
    expect(stored.waitingSince).toEqual(asked?.createdAt);
    expect(stored.replySince).toEqual(asked?.createdAt);
    expect(stored.replyBy?.getTime()).toBe(
      (asked?.createdAt.getTime() ?? 0) + 4 * 3_600_000
    );
    // The answer to the first question is news, though the second waits.
    expect((await session())[0]).toMatchObject({
      status: 'open',
      unread: true,
    });
  });

  it.each(['pending', 'resolved', 'open'] as const)(
    'takes the status %s an agent chose when the reply arrives, in their name',
    async status => {
      const id = await open();
      await reply(id, 'Under Settings.');
      events.length = 0;
      const changed = await agent('PATCH', `conversations/${id}`, { status });
      expect(changed.data.conversation).toMatchObject({
        status: 'open',
        heldStatus: status,
      });
      expect(await kinds(id)).not.toContain('status');
      expect(events).toEqual([]);

      go(60);
      await h.support.runJobs();
      expect(await row(id)).toMatchObject({
        status,
        heldStatus: null,
        heldStatusBy: null,
        resolvedAt: status === 'resolved' ? at(60) : null,
      });
      const me = (await agent('GET', 'me')).data.agent.id;
      const updated = events.filter(e => e.kind === 'conversation.updated');
      const timeline = (await detail(id)).events.filter(
        (e: { kind: string }) => e.kind === 'status'
      );
      if (status === 'open') {
        expect([updated, timeline]).toEqual([[], []]);
      } else {
        expect(updated).toMatchObject([
          { agentId: me, before: { status: 'open' } },
        ]);
        expect(timeline).toMatchObject([
          { agentId: me, data: { from: 'open', to: status } },
        ]);
      }
    }
  );

  it('waits for the last held reply before it is resolved', async () => {
    const id = await open();
    const first = await reply(id, 'First');
    await reply(id, 'Second');
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    await agent('POST', `conversations/${id}/messages/${first.id}/send`, {});
    expect((await thread(id)).conversation.status).toBe('pending');
    go(61);
    expect((await thread(id)).conversation.status).toBe('resolved');
  });

  it('stays resolved when the customer resolved it, and open when they then rated it bad', async () => {
    const [kept, rated] = [await open(), await open()];
    for (const id of [kept, rated]) {
      await reply(id, 'Under Settings.');
      await h.call('PATCH', `widget/conversations/${id}`, {
        user: 'ada',
        body: { status: 'resolved' },
      });
    }
    await h.call('POST', `widget/conversations/${rated}/rating`, {
      user: 'ada',
      body: { rating: 'bad' },
    });
    go(60);
    await h.support.runJobs();
    expect(await row(kept)).toMatchObject({
      status: 'resolved',
      waitingSince: null,
    });
    expect((await thread(kept)).messages).toHaveLength(2);
    expect(await row(rated)).toMatchObject({
      status: 'open',
      resolvedAt: null,
      waitingSince: expect.any(Date),
    });
  });

  it.each([
    ['before', 30],
    ['after', 120],
  ])(
    'wakes from a snooze that ends %s the reply arrives',
    async (_, minutes) => {
      const id = await open();
      await reply(id, 'Under Settings.');
      await agent('PATCH', `conversations/${id}`, {
        snoozedUntil: at(minutes).toISOString(),
      });
      expect((await thread(id)).conversation.status).toBe('open');
      go(59);
      await h.support.runJobs();
      expect(await listed('status=open')).toEqual([]);
      go(60);
      await h.support.runJobs();
      if (minutes > 60) {
        expect(await listed('status=snoozed')).toEqual([id]);
        go(minutes);
        await h.support.runJobs();
      }
      expect(await row(id)).toMatchObject({
        status: 'open',
        snoozedUntil: null,
      });
    }
  );

  it('counts for nobody as waiting, and raises no reminder or warning the reply will meet', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    await h.update('conversation', { id }, { respondBy: at(61) });
    expect((await agent('GET', 'unread')).data.waiting).toBe(0);
    go(59);
    expect(await h.support.runJobs()).toMatchObject({ reminders: 0, sla: 0 });
    // The customer waited long enough for a reminder, had nobody answered.
    await h.update('conversation', { id }, { waitingSince: at(-300) });
    expect((await h.support.runJobs()).reminders).toBe(0);
  });

  it('warns when the reply arrives too late for the target', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    await h.update(
      'conversation',
      { id },
      { respondBy: at(50), slaDueAt: at(50) }
    );
    go(51);
    expect((await h.support.runJobs()).sla).toBe(1);
  });

  it('cannot be merged either way until the reply is out', async () => {
    const [held, other] = [await open(), await open()];
    await reply(held, 'Under Settings.');
    for (const [from, to] of [
      [held, other],
      [other, held],
    ]) {
      expect(
        await agent('POST', `conversations/${from}/merge`, { targetId: to })
      ).toMatchObject({ status: 409, data: { code: 'held' } });
    }
    go(60);
    expect(
      (await agent('POST', `conversations/${other}/merge`, { targetId: held }))
        .status
    ).toBe(200);
  });

  it('is kept by retention until the reply is out and mailed', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    await h.call('PATCH', `widget/conversations/${id}`, {
      user: 'ada',
      body: { status: 'resolved' },
    });
    expect(await h.support.store.resolvedConversationIdsBefore(at(30))).toEqual(
      []
    );
    go(60);
    await h.support.runJobs();
    const expired = () => h.support.store.resolvedConversationIdsBefore(at(90));
    expect(await expired()).toEqual([]);
    go(63);
    await h.support.runJobs();
    expect(h.emails.filter(m => m.kind === 'customer-reply')).toHaveLength(1);
    expect(await expired()).toEqual([id]);
  });

  it('is not kept by retention for a mail that was given up', async () => {
    const id = await open();
    await reply(id, 'Under Settings.');
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    go(60);
    const refused = vi.spyOn(h.emails, 'push').mockImplementation(() => {
      throw new Error('Refused');
    });
    onTestFinished(() => refused.mockRestore());
    await h.support.runJobs();
    for (let hours = 2; hours < 8; hours++) {
      go(60 * hours);
      await h.support.runJobs();
    }
    expect(
      await h.support.store.resolvedConversationIdsBefore(at(900))
    ).toEqual([id]);
  });
});

describe('one reply to several conversations', () => {
  it('holds it where the tier asks for it, and resolves each once its reply is there', async () => {
    const [slow, fast] = [await open(), await open('fay')];
    const before = await thread(slow);
    const res = await agent('POST', 'conversations/bulk', {
      ids: [slow, fast],
      reply: 'Fixed in 2.1.',
      status: 'resolved',
    });
    expect(res.data).toEqual({ ok: true, held: [slow] });
    expect(await thread(slow)).toEqual(before);
    expect((await thread(fast, 'fay')).conversation.status).toBe('resolved');
    go(60);
    const { conversation, messages } = await thread(slow);
    expect(conversation.status).toBe('resolved');
    expect(messages.at(-1).body).toBe('Fixed in 2.1.');
  });

  it('names those that were answered but not resolved, apart from those to write to again', async () => {
    const [one, two] = [await open('fay'), await open('fay')];
    const { store } = h.support;
    const { updateConversations } = store;
    // The first call assigns both; the next resolves the first of them.
    const failing = vi
      .spyOn(store, 'updateConversations')
      .mockImplementationOnce(updateConversations)
      .mockRejectedValueOnce(new Error('gone'));
    const res = await agent('POST', 'conversations/bulk', {
      ids: [one, two],
      reply: 'Fixed in 2.1.',
      status: 'resolved',
    });
    failing.mockRestore();
    expect(res.data).toEqual({ ok: false, unchanged: [expect.any(String)] });
    const [left] = res.data.unchanged;
    expect((await row(left)).status).toBe('pending');
    expect((await row(left === one ? two : one)).status).toBe('resolved');
  });
});

describe('the configuration', () => {
  const harness = (
    minResponseMinutes: number,
    normal: Record<string, unknown> = {}
  ) =>
    createHarness({
      sla: {
        default: { minResponseMinutes, targets: { normal } },
      } as never,
    });

  it('refuses a least wait longer than a target of the same policy', () => {
    for (const target of [{ respond: 1 }, { reply: 1 }, { resolve: 1 }]) {
      expect(() => harness(61, target)).toThrow(/longer than a target/);
    }
    expect(() => harness(24 * 60 + 1, { respond: '1d' })).toThrow(
      /longer than a target/
    );
    expect(() => harness(0, { respond: 1 })).toThrow(/minResponseMinutes/);
  });
});
