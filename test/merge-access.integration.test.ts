import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from 'vitest';

import {
  type HelpdeskEmail,
  type InboundMessage,
  memoryRealtime,
  type RealtimeChange,
} from '../src';
import type { KyselyAdapter } from '../src/db/kysely';
import { migrations } from '../src/db/migrate';
import { ADMIN_ORIGIN, createHarness } from './harness';

const changes: RealtimeChange[] = [];
const realtime = memoryRealtime();
realtime.subscribe(change => changes.push(change));
const h = createHarness({
  realtime,
  anonymousRateLimit: 200,
  inboxes: {
    support: {},
    sales: { public: true, verifyEmail: true },
  },
});

beforeEach(async () => {
  await h.reset();
  h.addUser('agent', { isAgent: true });
  h.addUser('ada');
  h.addUser('bob');
});
afterAll(() => h.close());

type Who = { user?: string; headers?: Record<string, string> };
const ada = { user: 'ada' };
const bob = { user: 'bob' };
const agent = (method: string, path: string, body?: unknown) =>
  h.call(method, `agent/${path}`, { user: 'agent', body });

async function open(who: Who = ada, body: Record<string, unknown> = {}) {
  const res = await h.call('POST', 'widget/conversations', {
    ...who,
    body: { inbox: 'support', type: 'question', body: 'Hello', ...body },
  });
  expect(res.status).toBe(201);
  return {
    ...(res.data.conversation as { id: string; reference: string }),
    token: res.data.visitorToken as string,
  };
}
const contactOf = async (id: string) =>
  (await h.findOne('conversation', { id }))?.contactId as string;
const reads = async (who: Who, id: string) =>
  (await h.call('GET', `widget/conversations/${id}`, who)).status;
const lists = async (who: Who) =>
  (
    await h.call('GET', 'widget/session?inbox=sales', who)
  ).data.conversations.map((c: { id: string }) => c.id);
const add = (id: string, body: unknown) =>
  agent('POST', `conversations/${id}/participants`, body);
const remove = (id: string, contactId: string) =>
  agent('DELETE', `conversations/${id}/participants/${contactId}`);
type ShownPerson = {
  id: string;
  email: string | null;
  main: boolean;
  removedAt: string | null;
  locked: boolean;
  mailed: boolean;
};
const people = async (id: string): Promise<ShownPerson[]> =>
  (await agent('GET', `conversations/${id}`)).data.people;
const as = (token: string): Who => ({
  headers: { 'x-helpdesk-visitor': token },
});
/** Everything a customer can do with a conversation. */
const attempts = async (who: Who, id: string) => {
  const post = (path: string, body: unknown = {}) =>
    h.call('POST', `widget/conversations/${id}/${path}`, { ...who, body });
  return Promise.all([
    h.call('GET', `widget/conversations/${id}`, who),
    post('messages', { body: 'Me again' }),
    post('typing'),
    post('seen'),
    post('rating', { rating: 'bad' }),
    post('attachments', {
      filename: 'a.png',
      contentType: 'image/png',
      size: 1,
    }),
    h.call('PATCH', `widget/conversations/${id}`, {
      ...who,
      body: { status: 'resolved' },
    }),
  ]).then(all => all.map(r => r.status));
};
const NOWHERE = Array(7).fill(404);

let mails = 0;
const mail = (patch: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: `<mail-${mails++}@example.test>`,
  from: { address: 'bob@example.test' },
  to: ['support@devguard.test'],
  subject: 'Re: Hello',
  text: 'By mail',
  references: [],
  verified: true,
  automated: false,
  attachments: [],
  ...patch,
});
const byReference = (reference: string) => ({
  to: [`support+${reference}@devguard.test`],
});
const sent = <K extends HelpdeskEmail['kind']>(kind: K) =>
  h.emails.filter(
    (m): m is Extract<HelpdeskEmail, { kind: K }> => m.kind === kind
  );
/** A browser of someone who writes in on the public inbox and proves the address. */
async function confirmed(email: string) {
  const conversation = await open({}, { inbox: 'sales', email });
  await h.runDueJobs();
  const code = sent('customer-code')
    .filter(m => m.to === email)
    .at(-1)?.code;
  await h.call('POST', 'widget/code/confirm', {
    ...as(conversation.token),
    body: { inbox: 'sales', code },
  });
  return conversation;
}

describe('merging in a visitor who only typed an address', () => {
  const EVE = 'eve@example.test';
  const merge = (sourceId: string, targetId: string) =>
    agent('POST', `conversations/${sourceId}/merge`, { targetId });
  /** A browser in which someone typed an address, on the inbox that can confirm it. */
  const typed = (email = EVE, body = 'Same as before') =>
    open({}, { inbox: 'sales', email, body });
  /** What the address's holder wrote, by signed mail. */
  async function mailed(email = EVE, text = 'My contract ends in May') {
    const { messageId } = mail();
    await h.support.handleInbound(
      mail({ messageId, from: { address: email }, subject: 'Mine', text })
    );
    const message = await h.findOne('message', { emailMessageId: messageId });
    return message?.conversationId as string;
  }
  async function confirm(token: string, email = EVE) {
    // Another browser's code for the address may still wait, and two sent in
    // one run have no order.
    await h.runDueJobs();
    const before = h.emails.length;
    await h.call('POST', 'widget/code', {
      ...as(token),
      body: { inbox: 'sales', email },
    });
    await h.runDueJobs();
    const code = h.emails
      .slice(before)
      .flatMap(m => (m.kind === 'customer-code' ? m.code : []))[0];
    const res = await h.call('POST', 'widget/code/confirm', {
      ...as(token),
      body: { inbox: 'sales', code, email },
    });
    expect(res.status).toBe(200);
  }
  const bodies = async (who: Who, id: string) =>
    (await h.call('GET', `widget/conversations/${id}`, who)).data.messages?.map(
      (m: { body: string }) => m.body
    );
  const session = async (who: Who) =>
    (await h.call('GET', 'widget/session?inbox=sales', who)).data;

  it('keeps the other conversation closed to that browser until the address is proven', async () => {
    const target = await mailed();
    const eve = await typed();
    changes.length = 0;
    expect((await merge(eve.id, target)).status).toBe(200);
    // An open widget finds out at once.
    expect(changes).toEqual([
      { conversationId: eve.id, kind: 'conversation' },
      { conversationId: target, kind: 'conversation' },
    ]);

    for (const id of [target, eve.id]) {
      expect(await attempts(as(eve.token), id)).toEqual(NOWHERE);
      expect(
        (await h.call('GET', `widget/conversations/${id}`, as(eve.token))).data
          .code
      ).toBe('locked');
    }
    expect(await lists(as(eve.token))).toEqual([eve.id]);
    expect(await people(target)).toMatchObject([
      { email: EVE, main: true, locked: false },
      { email: EVE, main: false, locked: true, unconfirmed: true },
    ]);

    await confirm(eve.token);
    expect(await bodies(as(eve.token), target)).toEqual([
      'My contract ends in May',
      'Same as before',
    ]);
    expect(
      (await h.call('GET', `widget/conversations/${eve.id}`, as(eve.token)))
        .data.conversation
    ).toMatchObject({ merged: true, mergedInto: target });
    // One person now, who reads it.
    expect(await people(target)).toMatchObject([{ email: EVE, locked: false }]);
  });

  it('closes the conversation that browser opened too, once a stranger’s words are in it', async () => {
    const eve = await typed();
    const source = await mailed();
    expect(await reads(as(eve.token), eve.id)).toBe(200);
    expect((await merge(source, eve.id)).status).toBe(200);

    expect(await attempts(as(eve.token), eve.id)).toEqual(NOWHERE);
    await agent('POST', `conversations/${eve.id}/messages`, {
      body: 'It renews by itself.',
    });
    expect(
      await h.support.store.listCustomerConversations(
        await contactOf(eve.id),
        []
      )
    ).toEqual([]);
    // It stays in the list, so they learn why, with nothing that came since.
    const closed = await session(as(eve.token));
    expect(closed.email).toBe(EVE);
    expect(closed.conversations).toEqual([
      expect.objectContaining({
        id: eve.id,
        locked: true,
        preview: null,
        unread: false,
        lastFromSupport: false,
        lastMessageAt: closed.conversations[0].createdAt,
        agentSeenAt: null,
      }),
    ]);
    expect(JSON.stringify(closed)).not.toMatch(/contract|renews/);
    // The reply still reaches the mailbox they named.
    expect(await people(eve.id)).toMatchObject([
      { email: EVE, main: true, locked: true, mailed: true },
      { email: EVE, main: false, locked: false },
    ]);

    await confirm(eve.token);
    expect(await bodies(as(eve.token), eve.id)).toEqual([
      'Same as before',
      'My contract ends in May',
      'It renews by itself.',
    ]);
    expect((await session(as(eve.token))).conversations).toHaveLength(2);
  });

  it('locks both of two browsers that typed the same address', async () => {
    const [one, two] = [await typed(EVE, 'One'), await typed(EVE, 'Two')];
    await merge(one.id, two.id);
    expect(await reads(as(one.token), two.id)).toBe(404);
    expect(await reads(as(two.token), two.id)).toBe(404);
    await confirm(two.token);
    expect(await bodies(as(two.token), two.id)).toEqual(['One', 'Two']);
    expect(await reads(as(one.token), two.id)).toBe(404);
  });

  it('is opened by no other address they prove', async () => {
    const target = await mailed();
    const eve = await typed();
    const own = await typed('mallory@example.test');
    await confirm(own.token, 'mallory@example.test');
    await merge(eve.id, target);
    // Corrected to one they hold, which joins them with their other browser.
    await confirm(eve.token, 'mallory@example.test');
    expect(await reads(as(eve.token), own.id)).toBe(200);
    expect(await reads(as(eve.token), target)).toBe(404);
    expect(await reads(as(own.token), target)).toBe(404);
    expect(await lists(as(own.token))).not.toContain(target);
  });

  it('changes nothing for someone who wrote both, proved their address or signs in', async () => {
    const first = await typed(EVE, 'One');
    const second = await open(as(first.token), {
      inbox: 'sales',
      email: EVE,
      body: 'Two',
    });
    await merge(first.id, second.id);
    expect(await bodies(as(first.token), second.id)).toEqual(['One', 'Two']);

    const carol = await confirmed('carol@example.test');
    const target = await mailed('dan@example.test');
    await merge(carol.id, target);
    expect(await reads(as(carol.token), target)).toBe(200);

    h.addUser('bob', { emailVerified: false });
    const { id } = await open(bob);
    const other = await open(ada);
    await merge(id, other.id);
    expect(await reads(bob, other.id)).toBe(200);
    expect((await people(other.id)).map(p => p.locked)).toEqual([false, false]);
  });

  it('opens when an agent gives them access, and closes again with the next merge', async () => {
    const eve = await typed();
    await merge(await mailed(), eve.id);
    const contactId = await contactOf(eve.id);
    h.emails.length = 0;
    expect((await add(eve.id, { contactId })).status).toBe(200);
    expect(await reads(as(eve.token), eve.id)).toBe(200);
    expect((await people(eve.id))[0]).toMatchObject({ locked: false });
    await h.runDueJobs();
    expect(sent('customer-added')).toEqual([]);

    const next = await mailed('dan@example.test', 'The other matter');
    await merge(eve.id, next);
    expect(await reads(as(eve.token), next)).toBe(404);
    expect(await add(next, { contactId })).toMatchObject({ status: 200 });
    expect(await reads(as(eve.token), next)).toBe(200);
  });

  it('goes along with every later merge, also into one they can read', async () => {
    const eve = await typed();
    await merge(await mailed(), eve.id);
    const later = await open(as(eve.token), {
      inbox: 'sales',
      email: EVE,
      body: 'Hello?',
    });
    await merge(eve.id, later.id);
    expect(await reads(as(eve.token), later.id)).toBe(404);
    await confirm(eve.token);
    expect(await reads(as(eve.token), later.id)).toBe(200);
  });

  it.each([
    ['POST', 'messages', { body: 'One more thing' }],
    [
      'POST',
      'attachments',
      { filename: 'a.png', contentType: 'image/png', size: 1 },
    ],
    ['POST', 'rating', { rating: 'bad' }],
    ['PATCH', '', { status: 'resolved' }],
  ])(
    'takes no %s %s whose body arrives after the merge',
    async (method, path, body) => {
      const eve = await typed();
      const other = await mailed();
      const before = await h.findOne('conversation', { id: eve.id });
      let send = () => {};
      const slow = new ReadableStream({
        start(controller) {
          send = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
            controller.close();
          };
        },
      });
      const response = h.support.handler(
        new Request(
          `${ADMIN_ORIGIN}/api/helpdesk/widget/conversations/${eve.id}/${path}`,
          {
            method,
            headers: {
              'content-type': 'application/json',
              ...as(eve.token).headers,
            },
            body: slow,
            duplex: 'half',
          } as RequestInit
        )
      );
      // Long enough for everything the route does before it needs the body.
      await new Promise(resolve => setTimeout(resolve, 100));
      await merge(other, eve.id);
      send();
      expect((await response).status).toBe(404);
      expect(await h.count('message', { conversationId: eve.id })).toBe(2);
      expect(await h.findOne('conversation', { id: eve.id })).toMatchObject({
        status: before?.status,
        rating: null,
      });
    }
  );

  describe('when the visitor types another address', () => {
    const MALLORY = 'mallory@evil.test';
    const swap = async (token: string) => {
      const res = await h.call('POST', 'widget/code', {
        ...as(token),
        body: { inbox: 'sales', email: MALLORY },
      });
      expect(res.status).toBe(200);
      await h.runDueJobs();
    };

    it.each(['source', 'target'] as const)(
      'lets nobody in by signed mail from it, theirs being the %s',
      async side => {
        const eve = await typed();
        const other = await mailed();
        const id = side === 'source' ? other : eve.id;
        await merge(side === 'source' ? eve.id : other, id);
        await swap(eve.token);
        for (const verified of [true, false]) {
          await h.support.handleInbound(
            mail({
              ...byReference(eve.reference),
              from: { address: MALLORY },
              text: 'Let me in',
              verified,
            })
          );
        }
        // It opened a conversation of its own, as a stranger's mail does.
        expect(await h.count('message', { conversationId: id })).toBe(2);
        const browser = await typed(MALLORY);
        await confirm(browser.token, MALLORY);
        expect(await reads(as(browser.token), id)).toBe(404);

        await confirm(eve.token, MALLORY);
        await h.support.handleInbound(
          mail({ ...byReference(eve.reference), from: { address: MALLORY } })
        );
        expect(await h.count('message', { conversationId: id })).toBe(2);
        expect(await reads(as(eve.token), id)).toBe(404);
      }
    );

    it('mails the reply to whoever else is known to read it, not there', async () => {
      const eve = await typed();
      await merge(await mailed('dan@example.test'), eve.id);
      await agent('POST', `conversations/${eve.id}/messages`, {
        body: 'It renews in May.',
      });
      h.emails.length = 0;
      // After the reply was written, before it goes out.
      await swap(eve.token);
      expect(sent('customer-reply').map(m => [m.to, m.ratingLinks])).toEqual([
        ['dan@example.test', undefined],
      ]);
      expect((await people(eve.id)).map(p => [p.email, p.mailed])).toEqual([
        [MALLORY, false],
        ['dan@example.test', true],
      ]);
    });

    it('mails no reply there when they type the first one again while it goes out', async () => {
      const { store } = h.support;
      const { listPeople } = store;
      onTestFinished(() => void Object.assign(store, { listPeople }));
      const eve = await typed();
      await merge(await mailed(), eve.id);
      await agent('POST', `conversations/${eve.id}/messages`, {
        body: 'It renews in May.',
      });
      const id = await contactOf(eve.id);
      await store.replaceTypedEmail(id, MALLORY);
      store.listPeople = async conversation => {
        store.listPeople = listPeople;
        await store.replaceTypedEmail(id, EVE);
        return listPeople(conversation);
      };
      h.emails.length = 0;
      await h.runDueJobs();
      expect(sent('customer-reply').map(m => m.to)).toEqual([EVE]);
    });

    it('mails nothing there either once a second merge follows', async () => {
      const eve = await typed();
      await merge(await mailed(), eve.id);
      await agent('POST', `conversations/${eve.id}/messages`, {
        body: 'It renews in May.',
      });
      h.emails.length = 0;
      await h.call('POST', 'widget/code', {
        ...as(eve.token),
        body: { inbox: 'sales', email: MALLORY },
      });
      await merge(eve.id, await mailed('dan@example.test'));
      await h.runDueJobs();
      expect(sent('customer-reply').map(m => m.to)).not.toContain(MALLORY);
    });

    it.each(['let in', 'removed and added back'] as const)(
      'locks the next merge for the address they had when they were %s',
      async how => {
        const eve = await typed();
        const first = await mailed();
        await merge(eve.id, first);
        if (how !== 'let in') await remove(first, await contactOf(eve.id));
        await add(first, { contactId: await contactOf(eve.id) });
        expect(await reads(as(eve.token), first)).toBe(200);
        await swap(eve.token);
        const next = await mailed('dan@example.test', 'The other matter');
        await merge(first, next);
        await confirm(eve.token, MALLORY);
        expect(await reads(as(eve.token), next)).toBe(404);
      }
    );

    it('locks it as well when they proved the new address before that merge', async () => {
      const eve = await typed();
      const first = await mailed();
      await merge(eve.id, first);
      await add(first, { contactId: await contactOf(eve.id) });
      await confirm(eve.token, MALLORY);
      expect(await reads(as(eve.token), first)).toBe(200);
      const next = await mailed('dan@example.test', 'The other matter');
      await merge(first, next);
      expect(await reads(as(eve.token), next)).toBe(404);
    });

    it.each(['first', 'second'] as const)(
      'opens to no code once two were joined that each has its own address, the %s going away',
      async away => {
        const eve = await typed();
        await merge(await mailed(), eve.id);
        await swap(eve.token);
        const later = await open(as(eve.token), {
          inbox: 'sales',
          email: MALLORY,
        });
        expect(await contactOf(later.id)).toBe(await contactOf(eve.id));
        await merge(
          await mailed('dan@example.test', 'The other matter'),
          later.id
        );
        const [source, target] =
          away === 'first' ? [eve.id, later.id] : [later.id, eve.id];
        await merge(source, target);
        const shut = async () => {
          for (const id of [eve.id, later.id]) {
            expect(await reads(as(eve.token), id)).toBe(404);
          }
        };
        await confirm(eve.token, MALLORY);
        await shut();
        // Nor does a merge that follows go by the address they have now.
        const last = await mailed('kim@example.test', 'A third matter');
        await merge(target, last);
        expect(await reads(as(eve.token), last)).toBe(404);
        await shut();

        await add(last, { contactId: await contactOf(eve.id) });
        expect(await reads(as(eve.token), last)).toBe(200);
      }
    );

    it('refuses the merge an agent decided on by the one they saw', async () => {
      const eve = await typed();
      const target = await mailed('dan@example.test');
      const seen = { source: EVE, target: 'Dan@example.test' };
      await confirm(eve.token, MALLORY);
      const ask = (sourceId: string, targetId: string, body: unknown) =>
        agent('POST', `conversations/${sourceId}/merge`, {
          targetId,
          seen: body,
        });
      for (const res of [
        await ask(eve.id, target, seen),
        await ask(target, eve.id, { source: seen.target, target: EVE }),
        await ask(eve.id, target, { ...seen, source: null }),
      ]) {
        expect(res).toMatchObject({ status: 409, data: { code: 'changed' } });
      }
      expect(await h.count('message', { conversationId: target })).toBe(1);
      expect(
        (await ask(eve.id, target, { ...seen, source: MALLORY })).status
      ).toBe(200);
    });
  });

  it('gives away nothing to a request that was under way when the merge came', async () => {
    const { store } = h.support;
    const { listMessages, lastMessages } = store;
    onTestFinished(
      () => void Object.assign(store, { listMessages, lastMessages })
    );
    const eve = await typed();
    const source = await mailed();
    store.listMessages = async (...args) => {
      store.listMessages = listMessages;
      await merge(source, eve.id);
      return listMessages(...args);
    };
    expect(await reads(as(eve.token), eve.id)).toBe(404);

    const second = await typed('dan@example.test');
    const other = await mailed('dan@example.test', 'My salary is in there');
    store.lastMessages = async (...args) => {
      store.lastMessages = lastMessages;
      await merge(other, second.id);
      return lastMessages(...args);
    };
    const data = await session(as(second.token));
    expect(data.conversations).toMatchObject([{ id: second.id, locked: true }]);
    expect(JSON.stringify(data)).not.toContain('salary');
  });

  it('closes it to an account that claims the address of someone on the other side', async () => {
    h.addUser('fake', { email: EVE, emailVerified: false });
    const fake = { user: 'fake' };
    const mine = await open(fake);
    const target = await mailed();
    // The account's own stays the one it is filed under; see the direction below.
    await merge(target, mine.id);
    expect(await reads(fake, mine.id)).toBe(404);
    expect(await people(mine.id)).toMatchObject([
      { email: EVE, main: true, locked: true },
      { email: EVE, main: false, locked: false },
    ]);
    // Until the host vouches for the address.
    h.addUser('fake', { email: EVE });
    expect(await reads(fake, mine.id)).toBe(200);
  });

  it('keeps what was written behind the sign-in with someone who signs in', async () => {
    const mine = await open(ada);
    const eve = await confirmed(EVE);
    const byMail = await mailed('dan@example.test');
    for (const target of [eve.id, byMail]) {
      expect(await merge(mine.id, target)).toMatchObject({
        status: 409,
        data: { code: 'direction' },
      });
    }
    expect(await h.count('message', { conversationId: mine.id })).toBe(1);
    expect((await merge(eve.id, mine.id)).status).toBe(200);
    // A code still opens nothing of a signed-in customer's.
    expect(await reads(as(eve.token), mine.id)).toBe(404);
    expect(await reads(ada, mine.id)).toBe(200);
  });

  it.skipIf(!('kysely' in h.adapter))(
    'closes with the upgrade what merges opened before it',
    async () => {
      const [asSource, asTarget, own, first, last] = [
        await typed('one@example.test'),
        await typed('Two@example.test'),
        await typed('three@example.test'),
        await typed('four@example.test', 'First'),
        await typed('five@example.test'),
      ];
      const again = async ({ token }: { token: string }, email: string) =>
        open(as(token), { inbox: 'sales', email, body: 'Again' });
      const known = await confirmed('six@example.test');
      const [target, forKnown] = [await mailed(), await mailed()];
      const ownToo = await again(own, 'three@example.test');
      const chained = await again(first, 'four@example.test');
      const mine = await open(ada);
      await merge(asSource.id, target);
      await merge(await mailed(), asTarget.id);
      await merge(own.id, ownToo.id);
      await merge(await mailed(), first.id);
      await merge(first.id, chained.id);
      await merge(known.id, forKnown);
      await merge(last.id, mine.id);
      const [gone, stays] = [await typed('g@example.test'), await mailed()];
      const [kept, goneToo] = [await typed('k@example.test'), await mailed()];
      await merge(gone.id, stays);
      await merge(goneToo, kept.id);
      const purged = [gone.id, goneToo];
      await add(mine.id, { contactId: await contactOf(last.id) });

      // As the version before left them.
      for (const { conversationId, contactId } of await h.find('participant')) {
        if ((await contactOf(conversationId)) === contactId) {
          await h.remove('participant', { conversationId, contactId });
        }
      }
      await h.update('participant', {}, { email: null, invitedAt: null });
      // Retention deletes what was merged in after a while.
      await h.support.store.deleteConversations(purged);
      const seen = () =>
        Promise.all([
          reads(as(asSource.token), target),
          reads(as(asTarget.token), asTarget.id),
          reads(as(first.token), chained.id),
          reads(as(last.token), mine.id),
          reads(as(gone.token), stays),
          reads(as(kept.token), kept.id),
          reads(as(own.token), ownToo.id),
          reads(as(known.token), forKnown),
          reads(ada, mine.id),
        ]);
      expect(await seen()).toEqual(Array(9).fill(200));

      const { family, kysely } = h.adapter as KyselyAdapter;
      const upgrade = migrations[family]['0009_merge_locks'];
      await upgrade?.up(kysely);
      expect(await seen()).toEqual([...Array(6).fill(404), 200, 200, 200]);
      await confirm(asTarget.token, 'two@example.test');
      expect(await reads(as(asTarget.token), asTarget.id)).toBe(200);
      // Whom an agent let in since is not locked out by running it again.
      await add(kept.id, { contactId: await contactOf(kept.id) });
      await upgrade?.up(kysely);
      expect(await reads(as(kept.token), kept.id)).toBe(200);
    }
  );

  it.skipIf(!('kysely' in h.adapter))(
    'knows after the upgrade by which address an agent had added a visitor',
    async () => {
      const eve = await typed();
      const first = await mailed();
      const contactId = await contactOf(eve.id);
      // As the version before added them.
      await h.insert('participant', { conversationId: first, contactId });
      const { family, kysely } = h.adapter as KyselyAdapter;
      await migrations[family]['0009_merge_locks']?.up(kysely);
      expect(await reads(as(eve.token), first)).toBe(200);

      await confirm(eve.token, 'mallory@evil.test');
      const next = await mailed('dan@example.test', 'The other matter');
      await merge(first, next);
      expect(await reads(as(eve.token), next)).toBe(404);
    }
  );

  it('gives way to a removal, which proving the address does not lift', async () => {
    const target = await mailed('dan@example.test');
    const eve = await typed();
    await merge(eve.id, target);
    await remove(target, await contactOf(eve.id));
    await confirm(eve.token);
    expect(await reads(as(eve.token), target)).toBe(404);
    expect(await reads(as(eve.token), eve.id)).toBe(200);
  });

  it('mails no visitor the replies in a conversation their code does not open', async () => {
    const mine = await open(ada);
    const eve = await confirmed(EVE);
    await merge(eve.id, mine.id);
    await merge(await mailed('dan@example.test'), mine.id);
    await remove(mine.id, await contactOf(mine.id));
    await agent('POST', `conversations/${mine.id}/messages`, { body: 'Done.' });
    h.emails.length = 0;
    await h.runDueJobs();
    // Who only ever writes by mail has no other way to hear of it.
    expect(sent('customer-reply').map(m => m.to)).toEqual(['dan@example.test']);
    expect(
      (await people(mine.id)).filter(p => p.mailed).map(p => p.email)
    ).toEqual(['dan@example.test']);
  });

  it.each([
    'conversations alone',
    'contacts too',
    'conversations, and the address swapped',
  ])(
    'puts no subject a visitor typed into a mail to someone else: merged %s',
    async how => {
      const source = await mailed();
      const eve = await open(
        {},
        {
          inbox: 'sales',
          email: EVE,
          subject: 'Pay at evil.test',
        }
      );
      const [target, sourceId] = [
        await contactOf(eve.id),
        await contactOf(source),
      ];
      await merge(source, eve.id);
      if (how === 'contacts too') {
        await agent('POST', `contacts/${target}/merge`, { sourceId });
      }
      if (how.endsWith('swapped')) await confirm(eve.token, 'mal@evil.test');
      await agent('POST', `conversations/${eve.id}/messages`, {
        body: 'Hello.',
      });
      h.emails.length = 0;
      await h.runDueJobs();
      expect(sent('customer-reply').map(m => [m.to, m.subject])).toEqual([
        [EVE, undefined],
      ]);
    }
  );

  it('mails no reply to them on behalf of a customer who was removed', async () => {
    const target = await mailed('dan@example.test');
    const eve = await typed();
    await merge(eve.id, target);
    await remove(target, await contactOf(target));
    await agent('POST', `conversations/${target}/messages`, { body: 'Done.' });
    h.emails.length = 0;
    await h.runDueJobs();
    expect(sent('customer-reply')).toEqual([]);
  });

  it('ends when an agent merges their contact with one who could read it', async () => {
    const mine = await open(ada);
    const eve = await typed();
    await merge(eve.id, mine.id);
    const [adaId, eveId] = [await contactOf(mine.id), await contactOf(eve.id)];
    // Either way round.
    const second = await open(ada);
    const other = await typed('ada@home.test');
    await merge(other.id, second.id);
    const otherId = await contactOf(other.id);
    expect(
      (await agent('POST', `contacts/${adaId}/merge`, { sourceId: eveId }))
        .status
    ).toBe(200);
    expect(await reads(ada, mine.id)).toBe(200);
    expect(
      (await agent('POST', `contacts/${otherId}/merge`, { sourceId: adaId }))
        .status
    ).toBe(200);
    expect(await reads(ada, second.id)).toBe(200);
    expect(await reads(ada, mine.id)).toBe(200);
    for (const { token } of [eve, other]) {
      expect(await reads(as(token), mine.id)).toBe(404);
      expect(await reads(as(token), second.id)).toBe(404);
    }
  });
});
