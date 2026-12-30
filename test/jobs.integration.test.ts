import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { HelpdeskConfig, HelpdeskEmail } from '../src';
import { createHarness, DAY, type Harness, MINUTE } from './harness';

const all: Harness[] = [];
async function make(overrides: Partial<HelpdeskConfig>) {
  const h = createHarness(overrides);
  all.push(h);
  await h.reset();
  h.addUser('carol');
  return h;
}
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  for (const h of all) await h.close();
});

async function open(h: Harness, subject: string) {
  const res = await h.call('POST', 'widget/conversations', {
    user: 'carol',
    body: { inbox: 'support', type: 'question', subject, body: 'Hello' },
  });
  expect(res.status).toBe(201);
  return res.data.conversation.id as string;
}

async function agents(h: Harness, ...names: string[]) {
  for (const name of names) {
    h.addUser(name, { isAgent: true });
    await h.call('GET', 'agent/me', { user: name });
  }
}

const subject = (m: HelpdeskEmail) => ('subject' in m ? m.subject : m.kind);

describe('mail to several agents', () => {
  it('reaches each of them once when one address is refused', async () => {
    const sent: string[] = [];
    const h = await make({
      email: {
        async send(m) {
          if (m.to === 'ana@example.test') throw new Error('422');
          sent.push(m.to);
        },
      },
    });
    await agents(h, 'ana', 'ben', 'cem');
    await open(h, 'Export');
    for (let i = 0; i < 6; i++) await h.runDueJobs();
    expect(sent.sort()).toEqual(['ben@example.test', 'cem@example.test']);
    const [job] = await h.find('job');
    expect(job).toMatchObject({ attempts: 5, lastError: '422' });
  });

  it('goes out late to the one whose address was refused at first', async () => {
    const sent: string[] = [];
    let down = true;
    const h = await make({
      email: {
        async send(m) {
          if (down && m.to === 'ana@example.test') throw new Error('timeout');
          sent.push(m.to);
        },
      },
    });
    await agents(h, 'ana', 'ben');
    await open(h, 'Export');
    await h.runDueJobs();
    down = false;
    await h.runDueJobs();
    expect(sent).toEqual(['ben@example.test', 'ana@example.test']);
    expect(await h.count('job')).toBe(0);
  });
});

it('mails no address twice when its contact was merged between two attempts', async () => {
  const sent: string[] = [];
  let down = true;
  const h = await make({
    email: {
      async send(m) {
        if (down && m.to === 'dan@example.test') throw new Error('timeout');
        if (m.kind === 'customer-reply') sent.push(m.to);
      },
    },
  });
  await agents(h, 'ana');
  const id = await open(h, 'Export');
  const ana = (method: string, path: string, body?: unknown) =>
    h.call(method, `agent/conversations/${id}/${path}`, { user: 'ana', body });
  for (const email of ['bob@example.test', 'dan@example.test']) {
    await ana('POST', 'participants', { email });
  }
  const customer = (await h.findOne('conversation', { id }))?.contactId;
  await ana('DELETE', `participants/${customer}`);
  await ana('POST', 'messages', { body: 'Fixed' });
  await h.runDueJobs();
  expect(sent).toEqual(['bob@example.test']);

  const { store } = h.support;
  const added = await h.findOne('contact', { email: 'bob@example.test' });
  const account = await store.createContact(
    { name: 'Bob', email: 'bob@example.test' },
    { channel: 'host', externalId: 'user-bob', verified: true }
  );
  await store.addIdentity(account.id, {
    channel: 'email',
    externalId: 'bob@example.test',
    verified: true,
  });
  await store.mergeContacts(account.id, added?.id ?? '');
  down = false;
  await h.runDueJobs();
  expect(sent).toEqual(['bob@example.test', 'dan@example.test']);
});

it('mails whoever took the conversation over since the first attempt', async () => {
  const sent: string[] = [];
  const h = await make({
    email: {
      async send(m) {
        if (m.to === 'ana@example.test') throw new Error('422');
        sent.push(m.to);
      },
    },
  });
  await agents(h, 'ana', 'ben');
  const id = await open(h, 'Export');
  const assign = async (name: string) => {
    const agent = await h.findOne('agent', { email: `${name}@example.test` });
    await h.update('conversation', { id }, { assigneeId: agent?.id });
  };
  await assign('ana');
  await h.runDueJobs();
  await assign('ben');
  await h.runDueJobs();
  expect(sent).toEqual(['ben@example.test']);
});

it('mails a late reply although retention deleted the merged conversation it was written in', async () => {
  const h = await make({ retentionDays: 30 });
  h.addUser('dan');
  await agents(h, 'ana');
  const source = await open(h, 'Export');
  const target = (
    await h.call('POST', 'widget/conversations', {
      user: 'dan',
      body: {
        inbox: 'support',
        type: 'question',
        subject: 'Private',
        body: 'Hello',
      },
    })
  ).data.conversation;
  await h.call('POST', `agent/conversations/${source}/messages`, {
    user: 'ana',
    body: { body: 'Fixed' },
  });
  await h.call('POST', `agent/conversations/${source}/merge`, {
    user: 'ana',
    body: { targetId: target.id },
  });
  await h.update(
    'conversation',
    { id: source },
    { resolvedAt: new Date(Date.now() - 40 * DAY) }
  );
  await h.support.runJobs();
  expect(await h.count('conversation', { id: source })).toBe(0);

  await h.runDueJobs();
  const mails = h.emails.filter(m => m.kind === 'customer-reply');
  expect(mails).toEqual([
    expect.objectContaining({
      to: 'carol@example.test',
      body: 'Fixed',
      reference: target.reference,
      subject: undefined,
    }),
  ]);
});

describe('a send that hangs', () => {
  const later = (ms: number) =>
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });

  it('is given up on, and holds back no other mail', async () => {
    const sent: string[] = [];
    let hung = () => {};
    const h = await make({
      email: {
        async send(m) {
          if (subject(m) === 'Stuck') {
            hung();
            await new Promise(() => {});
          }
          sent.push(String(subject(m)));
        },
      },
    });
    await agents(h, 'ana');
    await open(h, 'Stuck');
    await open(h, 'Export');
    await open(h, 'Invoice');
    for (let run = 0; run < 7; run++) {
      later(3 * MINUTE);
      await Promise.race([
        h.support.runJobs(),
        new Promise<void>(resolve => {
          hung = resolve;
        }),
      ]);
    }
    expect(sent.sort()).toEqual(['Export', 'Invoice']);
    const [job] = await h.find('job');
    expect(job).toMatchObject({ attempts: 5, lastError: 'Did not finish' });
    expect(job?.runAt.getUTCFullYear()).toBe(9999);
  });

  it('is not joined by a second copy of the mail behind it', async () => {
    const sent: string[] = [];
    let release = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let started = () => {};
    const first = new Promise<void>(resolve => {
      started = resolve;
    });
    const h = await make({
      email: {
        async send(m) {
          sent.push(String(subject(m)));
          if (sent.length === 1) {
            started();
            await gate;
          }
        },
      },
    });
    await agents(h, 'ana');
    await open(h, 'One');
    await open(h, 'Two');
    await open(h, 'Three');
    const slow = h.support.runJobs();
    await first;
    // Past the claim of anything the slow run might have taken along.
    later(3 * MINUTE);
    await h.support.runJobs();
    release();
    await slow;
    expect(sent.filter(s => s !== sent[0]).sort()).toHaveLength(2);
    expect(new Set(sent).size).toBe(3);
  });
});

describe('deleting old conversations', () => {
  const age = async (h: Harness, id: string, files: number) => {
    for (let i = 0; i < files; i++) {
      await h.insert('attachment', {
        conversationId: id,
        key: `${id}/${i}`,
        filename: 'f',
        contentType: 'text/plain',
        size: 1,
        uploaded: true,
      });
    }
    await h.update(
      'conversation',
      { id },
      {
        status: 'resolved',
        resolvedAt: new Date(Date.now() - 40 * DAY),
        waitingSince: null,
      }
    );
  };

  it('comes after the mail that is due and stops when its time is up, one conversation further each run', async () => {
    const h = await make({ retentionDays: 30 });
    await agents(h, 'ana');
    h.storage.delete = async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
    };
    const old = [
      await open(h, 'a'),
      await open(h, 'b'),
      await open(h, 'c'),
      await open(h, 'd'),
    ];
    await h.remove('job', {});
    for (const id of old) await age(h, id, 4);
    await open(h, 'New');

    const first = await h.support.runJobs({ budgetMs: 0 });
    expect(first.retention).toBe(1);
    expect(await h.count('conversation')).toBe(4);
    const second = await h.support.runJobs();
    expect(second).toMatchObject({ jobs: 1, retention: 3, errors: [] });
    expect(h.emails.map(subject)).toEqual(['New']);
    expect(await h.count('conversation')).toBe(1);
  });

  it('goes on past a file that cannot be deleted', async () => {
    const h = await make({ retentionDays: 30 });
    const stuck = await open(h, 'stuck');
    const fine = await open(h, 'fine');
    await age(h, stuck, 1);
    await age(h, fine, 1);
    h.storage.delete = async key => {
      if (key.startsWith(stuck)) throw new Error('denied');
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const report = await h.support.runJobs();
    expect(report).toMatchObject({ retention: 1, errors: ['retention'] });
    expect((await h.find('conversation')).map(c => c.id)).toEqual([stuck]);
  });
});
