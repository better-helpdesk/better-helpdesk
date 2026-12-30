import {
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import {
  exportConversations,
  type HelpdeskEmail,
  type InboundMessage,
  importConversations,
  memoryRealtime,
  type RealtimeChange,
} from '../src';
import { createHarness, DAY, WWW_ORIGIN } from './harness';

const changes: RealtimeChange[] = [];
const realtime = memoryRealtime();
realtime.subscribe(change => changes.push(change));
const WIDGET_URL = 'https://www.test/help/?from=mail';
const h = createHarness({
  realtime,
  anonymousRateLimit: 200,
  teamName: { en: 'The Acme team' },
  inboxes: {
    support: { widgetUrl: WIDGET_URL },
    sales: {
      public: true,
      verifyEmail: true,
      widgetUrl: WIDGET_URL,
      allowedOrigins: [WWW_ORIGIN],
    },
    quiet: { public: true },
  },
});
const orgA = { id: 'org-a', name: 'Org A' };

beforeEach(async () => {
  await h.reset();
  changes.length = 0;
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
const personId = async (id: string, email: string) =>
  (await people(id)).find(p => p.email === email)?.id as string;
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

/** A company that they and Cleo belong to. */
async function companyOf(...who: { user: string }[]) {
  for (const { user } of [...who, { user: 'cleo' }]) {
    h.addUser(user, { orgs: [orgA] });
  }
  const { id } = await open({ user: 'cleo' }, { orgId: orgA.id });
  return (await h.findOne('conversation', { id }))?.companyId;
}
/** The same browser proves another address, and goes by that from then on. */
async function moves(token: string, email: string) {
  const ask = { ...as(token), body: { inbox: 'sales', email } };
  expect((await h.call('POST', 'widget/code', ask)).status).toBe(200);
  await h.runDueJobs();
  const code = sent('customer-code')
    .filter(m => m.to === email)
    .at(-1)?.code;
  const confirm = { ...ask, body: { ...ask.body, code } };
  expect((await h.call('POST', 'widget/code/confirm', confirm)).status).toBe(
    200
  );
}
/** What an export of everything holds, read back in its place. */
async function moveInstall() {
  const lines: string[] = [];
  for await (const c of exportConversations(h.support.store, {
    prefix: 'DG',
  })) {
    lines.push(JSON.stringify(c));
  }
  await h.support.store.deleteConversations(
    (await h.find('conversation')).map(c => c.id)
  );
  await importConversations(h.support.store, lines);
  return (await h.find('conversation'))[0]?.id ?? '';
}

describe('removing someone', () => {
  it('closes the conversation to them on every route, keeps what they wrote and says who did it', async () => {
    const { id } = await open();
    await add(id, { email: 'bob@example.test' });
    await h.call('POST', `widget/conversations/${id}/messages`, {
      ...bob,
      body: { body: 'I am in too' },
    });
    const own = await open(bob);
    changes.length = 0;

    expect(
      (await remove(id, await personId(id, 'bob@example.test'))).status
    ).toBe(200);
    expect(await attempts(bob, id)).toEqual(NOWHERE);
    expect(await lists(bob)).toEqual([own.id]);
    const { messages, events } = (await agent('GET', `conversations/${id}`))
      .data;
    expect(messages.map((m: { body: string }) => m.body)).toEqual([
      'Hello',
      'I am in too',
    ]);
    expect(events.at(-1)).toMatchObject({
      kind: 'participant.removed',
      agentName: 'agent',
    });
    // Their widget hears of it, and finds the conversation gone.
    expect(changes).toContainEqual({
      conversationId: id,
      kind: 'conversation',
    });
    expect(await reads(ada, id)).toBe(200);
  });

  it('removes the contact it is filed under too, and keeps it filed there', async () => {
    const { id } = await open(ada, { orgId: undefined });
    const contactId = await contactOf(id);
    await remove(id, contactId);
    expect(await attempts(ada, id)).toEqual(NOWHERE);
    expect(await lists(ada)).toEqual([]);
    expect(await contactOf(id)).toBe(contactId);
    expect(await people(id)).toMatchObject([
      { id: contactId, main: true, removedAt: expect.any(String) },
    ]);
  });

  it('holds against sharing with their company, also for a contact of theirs we do not know yet', async () => {
    h.addUser('ada', { orgs: [orgA] });
    h.addUser('cleo', { orgs: [orgA] });
    const { id } = await open(ada, { orgId: orgA.id, sharedWithCompany: true });
    expect(await reads({ user: 'cleo' }, id)).toBe(200);
    // Known here by mail alone, so her account has no contact.
    await add(id, { email: 'cleo@example.test' });
    await remove(id, await personId(id, 'cleo@example.test'));
    expect(await h.count('contact', { email: 'cleo@example.test' })).toBe(1);
    expect(await reads({ user: 'cleo' }, id)).toBe(404);
    expect(await lists({ user: 'cleo' })).toEqual([]);
    await remove(id, await contactOf(id));
    expect(await reads(ada, id)).toBe(404);
  });

  it('makes a stranger of them by mail, signed, unsigned or automatic', async () => {
    const { id, reference } = await open();
    await add(id, { email: 'bob@example.test' });
    const first = mail(byReference(reference));
    await h.support.handleInbound(first);
    expect(await h.count('message', { conversationId: id })).toBe(2);
    await remove(id, await personId(id, 'bob@example.test'));

    for (const patch of [
      byReference(reference),
      { inReplyTo: first.messageId },
      { ...byReference(reference), verified: false },
      { inReplyTo: first.messageId, automated: true },
      { ...byReference(reference), automated: true },
    ]) {
      await h.support.handleInbound(mail(patch));
    }
    expect(await h.count('message', { conversationId: id })).toBe(2);
    // The three a person wrote opened conversations of their own.
    expect(await h.count('conversation')).toBe(4);
    expect((await people(id)).filter(p => !p.removedAt)).toHaveLength(1);
  });

  it('lists an account apart from the holder of its address until the host vouches for it', async () => {
    h.addUser('ada', { emailVerified: false });
    const { id, reference } = await open();
    // Her mail proves the address, her account does not, so she gets a second contact.
    await h.support.handleInbound(
      mail({ from: { address: 'ada@example.test' }, ...byReference(reference) })
    );
    expect(await people(id)).toMatchObject([
      { email: 'ada@example.test', main: true, unconfirmed: true },
      { email: 'ada@example.test', main: false, unconfirmed: false },
    ]);
    await remove(id, await contactOf(id));
    expect(await reads(ada, id)).toBe(404);
    // The host vouching for the address joins the two; she stays out, then in.
    h.addUser('ada');
    expect(await reads(ada, id)).toBe(404);
    await lists(ada);
    expect(await h.count('contact', { email: 'ada@example.test' })).toBe(1);
    expect(await people(id)).toHaveLength(1);
    expect(await reads(ada, id)).toBe(404);
    await add(id, { contactId: await contactOf(id) });
    expect(await reads(ada, id)).toBe(200);
  });

  it('keeps an account out when the holder of the address it claims is added', async () => {
    h.addUser('eve', { email: 'bob@example.test', emailVerified: false });
    h.addUser('bob', { orgs: [orgA] });
    const eve = { user: 'eve' };
    const { id } = await open(eve);
    await remove(id, await contactOf(id));
    expect(await reads(eve, id)).toBe(404);
    await add(id, { email: 'bob@example.test' });
    await h.runDueJobs();
    expect(sent('customer-added').map(m => m.to)).toEqual(['bob@example.test']);
    expect(await reads(bob, id)).toBe(200);
    expect(await reads(eve, id)).toBe(404);

    // Nor does the removal cost Bob what his company shares.
    h.addUser('eve', {
      email: 'bob@example.test',
      emailVerified: false,
      orgs: [orgA],
    });
    const shared = await open(eve, { orgId: 'org-a', sharedWithCompany: true });
    await remove(shared.id, await contactOf(shared.id));
    expect(await reads(eve, shared.id)).toBe(404);
    expect(await reads(bob, shared.id)).toBe(200);
  });

  it('is not lifted by adding an account that only claims the address', async () => {
    h.addUser('eve', { email: 'bob@example.test', emailVerified: false });
    const eve = { user: 'eve' };
    const { id } = await open();
    const hers = await contactOf((await open(eve)).id);
    const his = await contactOf((await open(bob)).id);
    await add(id, { contactId: his });
    await h.runDueJobs();
    await remove(id, his);
    h.emails.length = 0;
    // She would stay out by the address, and an invitation would go to him.
    const refused = await add(id, { contactId: hers });
    expect([refused.status, refused.data.code]).toEqual([409, 'removed']);
    await h.runDueJobs();
    expect(h.emails).toEqual([]);
    expect(await reads(eve, id)).toBe(404);
    expect(await reads(bob, id)).toBe(404);
    await add(id, { contactId: his });
    await add(id, { contactId: hers });
    expect(await reads(eve, id)).toBe(200);
    expect(await reads(bob, id)).toBe(200);
    // Agents can tell the two apart before they pick one.
    const found = await agent('GET', 'contacts?q=bob@example.test');
    expect(
      Object.fromEntries(
        found.data.contacts.map((c: { id: string; unconfirmed: boolean }) => [
          c.id,
          c.unconfirmed,
        ])
      )
    ).toEqual({ [hers]: true, [his]: false });
  });

  it('holds for an account that proved another address than the one it goes by', async () => {
    h.addUser('eve', { email: 'bob@example.test', emailVerified: false });
    const eve = { user: 'eve' };
    const { id } = await open(eve);
    const hers = await contactOf(id);
    await h.support.handleInbound(mail({ from: { address: 'eve@evil.test' } }));
    const other = await h.findOne('contact', { email: 'eve@evil.test' });
    await h.support.store.mergeContacts(hers, other?.id ?? '');
    expect(await people(id)).toMatchObject([
      { email: 'bob@example.test', unconfirmed: true },
    ]);
    await remove(id, hers);
    await add(id, { email: 'bob@example.test' });
    expect(await reads(bob, id)).toBe(200);
    expect(await reads(eve, id)).toBe(404);
  });

  it('holds for whoever proves another address of theirs, before they ever wrote', async () => {
    h.addUser('ada', { orgs: [orgA] });
    const { id } = await open(ada, { orgId: 'org-a', sharedWithCompany: true });
    // One person by mail, known by two addresses.
    for (const address of ['bob@example.test', 'robert@example.test']) {
      await h.support.handleInbound(mail({ from: { address } }));
    }
    const [work, home] = await Promise.all(
      ['bob@example.test', 'robert@example.test'].map(email =>
        h.findOne('contact', { email })
      )
    );
    await h.support.store.mergeContacts(home?.id ?? '', work?.id ?? '');
    await add(id, { contactId: home?.id });
    await remove(id, home?.id ?? '');
    h.addUser('bob', { orgs: [orgA] });
    expect(await attempts(bob, id)).toEqual(NOWHERE);
    expect(await lists(bob)).toEqual([]);
  });

  it('holds for a colleague who reads along by sharing, and is on no list', async () => {
    h.addUser('ada', { orgs: [orgA] });
    h.addUser('cleo', { orgs: [orgA] });
    const cleo = { user: 'cleo' };
    const { id } = await open(ada, { orgId: 'org-a', sharedWithCompany: true });
    await h.call('POST', `widget/conversations/${id}/messages`, {
      ...cleo,
      body: { body: 'Same here' },
    });
    const { contactId } = (await h.findOne('message', {
      body: 'Same here',
    })) as { contactId: string };
    expect((await remove(id, contactId)).status).toBe(200);
    expect(await attempts(cleo, id)).toEqual(NOWHERE);
    expect(await reads(ada, id)).toBe(200);
  });

  it('removes a visitor who only typed an address without touching its holder', async () => {
    const { id, token } = await open(
      {},
      {
        inbox: 'sales',
        email: 'bob@example.test',
      }
    );
    await add(id, { email: 'bob@example.test' });
    expect(await people(id)).toMatchObject([
      { main: true, unconfirmed: true },
      { main: false, unconfirmed: false },
    ]);
    await remove(id, await contactOf(id));
    expect(await reads(as(token), id)).toBe(404);
    expect(await reads(bob, id)).toBe(200);
  });

  it('holds for the address they went by then, until an agent adds that address', async () => {
    h.addUser('ada', { orgs: [orgA] });
    h.addUser('bob', { orgs: [orgA] });
    const { id } = await open(ada, { orgId: orgA.id, sharedWithCompany: true });
    const visitor = await confirmed('bob@example.test');
    const contactId = await contactOf(visitor.id);
    await add(id, { contactId });
    await remove(id, contactId);
    await moves(visitor.token, 'robert@example.test');
    expect(await reads(bob, id)).toBe(404);

    await add(id, { email: 'bob@example.test' });
    expect(await reads(bob, id)).toBe(200);
    expect(await reads(as(visitor.token), id)).toBe(404);
    expect(
      (await people(id)).map(p => [p.email, p.removedAt !== null])
    ).toEqual(
      expect.arrayContaining([
        ['ada@example.test', false],
        ['robert@example.test', true],
        ['bob@example.test', false],
      ])
    );

    await h.support.store.deleteConversations([visitor.id]);
    const copy = await moveInstall();
    await h.update(
      'conversation',
      { id: copy },
      {
        companyId: await companyOf(bob, { user: 'robert' }),
        sharedWithCompany: true,
      }
    );
    expect(await reads(bob, copy)).toBe(200);
    expect(await reads({ user: 'robert' }, copy)).toBe(404);
  });

  it('holds for the address they prove later, as the agents see it', async () => {
    h.addUser('ada', { orgs: [orgA] });
    const robert = { user: 'robert' };
    h.addUser('robert', { orgs: [orgA] });
    for (const alone of [false, true]) {
      const { id, reference } = await open(ada, {
        orgId: orgA.id,
        sharedWithCompany: true,
      });
      await add(id, { contactId: await contactOf((await open(robert)).id) });
      const visitor = alone
        ? await open({}, { inbox: 'sales', email: 'bobby@example.test' })
        : await confirmed('bob@example.test');
      const contactId = await contactOf(visitor.id);
      await add(id, { contactId });
      await remove(id, contactId);
      expect(await reads(robert, id)).toBe(200);

      await moves(visitor.token, 'robert@example.test');
      expect(
        (await people(id)).find(p => p.email === 'robert@example.test')
      ).toMatchObject({ removedAt: expect.any(String), mailed: false });
      expect(await attempts(robert, id)).toEqual(NOWHERE);
      expect(await lists(robert)).not.toContain(id);
      await h.support.handleInbound(
        mail({
          from: { address: 'robert@example.test' },
          ...byReference(reference),
        })
      );
      expect(await h.count('message', { conversationId: id })).toBe(1);
      expect(await reads(ada, id)).toBe(200);
    }
  });

  it('keeps the address of a removal when another contact of theirs is removed later', async () => {
    const robert = { user: 'robert' };
    const companyId = await companyOf(bob, robert);
    const { id } = await open();
    await h.update(
      'conversation',
      { id },
      { companyId, sharedWithCompany: true }
    );
    const account = await contactOf((await open(robert)).id);
    await add(id, { contactId: account });
    const visitor = await confirmed('bob@example.test');
    const contactId = await contactOf(visitor.id);
    await add(id, { contactId });
    await remove(id, contactId);
    await moves(visitor.token, 'robert@example.test');
    await remove(id, account);
    expect(await reads(bob, id)).toBe(404);
    expect(await reads(robert, id)).toBe(404);
    expect(await reads({ user: 'cleo' }, id)).toBe(200);
  });

  it('refuses it on a conversation that was merged away, or for a contact that does not exist', async () => {
    const [source, target] = [await open(), await open()];
    expect((await remove(target.id, target.id)).status).toBe(404);
    expect(await people(target.id)).toHaveLength(1);
    await agent('POST', `conversations/${source.id}/merge`, {
      targetId: target.id,
    });
    expect((await remove(source.id, await contactOf(source.id))).status).toBe(
      409
    );
    expect((await add(source.id, { email: 'bob@example.test' })).status).toBe(
      409
    );
  });

  it('stops mail and rating links that were already on their way', async () => {
    const { id } = await open();
    await agent('POST', `conversations/${id}/messages`, { body: 'Answer' });
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    await h.runDueJobs();
    const link = new URL(sent('customer-reply')[0]?.ratingLinks?.bad ?? '');
    const path = `rate${link.search}`;
    await agent('POST', `conversations/${id}/messages`, { body: 'More' });
    await remove(id, await contactOf(id));
    h.emails.length = 0;
    await h.runDueJobs();
    expect(sent('customer-reply')).toEqual([]);
    for (const method of ['GET', 'POST']) {
      const page = await h.support.handler(
        new Request(`https://app.test/api/helpdesk/${path}`, { method })
      );
      expect(page.status).toBe(404);
    }
    expect((await h.findOne('conversation', { id }))?.rating).toBeNull();
  });
});

describe('removal and merges', () => {
  it('holds for the merged contact, whichever side it was on', async () => {
    for (const removedFirst of [true, false]) {
      await h.reset();
      h.addUser('agent', { isAgent: true });
      h.addUser('ada');
      h.addUser('bob');
      const { id } = await open();
      await open(bob);
      await h.support.handleInbound(
        mail({ from: { address: 'bobby@example.test' } })
      );
      const account = (
        await h.findOne('contact', { email: 'bob@example.test' })
      )?.id as string;
      const other = (
        await h.findOne('contact', { email: 'bobby@example.test' })
      )?.id as string;
      await add(id, { contactId: account });
      await add(id, { contactId: other });
      await remove(id, removedFirst ? account : other);
      await h.support.store.mergeContacts(account, other);
      expect(await reads(bob, id)).toBe(404);
      expect(
        (await agent('GET', `conversations/${id}`)).data.events
      ).toContainEqual(
        expect.objectContaining({
          kind: 'participant.removed',
          data: { contactId: account },
        })
      );
    }
  });

  it('refuses a merge that would let a removed person read on, or take the conversation from its reader', async () => {
    const [first, second] = [await open(), await open()];
    await add(first.id, { email: 'bob@example.test' });
    await add(second.id, { email: 'bob@example.test' });
    await remove(first.id, await personId(first.id, 'bob@example.test'));
    for (const [from, to] of [
      [first.id, second.id],
      [second.id, first.id],
    ]) {
      expect(
        await agent('POST', `conversations/${from}/merge`, { targetId: to })
      ).toMatchObject({ status: 409, data: { code: 'removed' } });
    }
    expect(await h.count('conversation', { mergedIntoId: null })).toBe(2);
  });

  it('refuses one that would let in who holds the address someone was removed by', async () => {
    const visitor = await confirmed('bob@example.test');
    const [first, second] = [await open(), await open()];
    const contactId = await contactOf(visitor.id);
    await add(first.id, { contactId });
    await remove(first.id, contactId);
    await moves(visitor.token, 'robert@example.test');
    await add(second.id, { email: 'bob@example.test' });
    for (const [from, to] of [
      [first.id, second.id],
      [second.id, first.id],
    ]) {
      expect(
        await agent('POST', `conversations/${from}/merge`, { targetId: to })
      ).toMatchObject({ status: 409, data: { code: 'removed' } });
    }
    expect(await reads(bob, second.id)).toBe(200);
  });

  it('keeps out both addresses of someone removed from each side by another', async () => {
    for (const forward of [true, false]) {
      await h.reset();
      h.addUser('agent', { isAgent: true });
      for (const user of ['ada', 'bob', 'robert', 'cleo']) {
        h.addUser(user, { orgs: [orgA] });
      }
      const shared = { orgId: orgA.id, sharedWithCompany: true };
      const [first, second] = [
        await open(ada, shared),
        await open(ada, shared),
      ];
      const visitor = await confirmed('bob@example.test');
      const contactId = await contactOf(visitor.id);
      await add(first.id, { contactId });
      await add(second.id, { contactId });
      await remove(first.id, contactId);
      await moves(visitor.token, 'robert@example.test');
      await remove(second.id, contactId);

      const [from, to] = forward
        ? [first.id, second.id]
        : [second.id, first.id];
      expect(
        (await agent('POST', `conversations/${from}/merge`, { targetId: to }))
          .status
      ).toBe(200);
      expect(await reads(bob, to)).toBe(404);
      expect(await reads({ user: 'robert' }, to)).toBe(404);
      expect(await reads(as(visitor.token), to)).toBe(404);
      expect(await reads({ user: 'cleo' }, to)).toBe(200);
    }
  });

  it('never takes the customer for whoever had an address of theirs before', async () => {
    const [first, second] = [await open(), await open()];
    const visitor = await confirmed('bob@example.test');
    const contactId = await contactOf(visitor.id);
    for (const { id } of [first, second]) await add(id, { contactId });
    await remove(first.id, contactId);
    await moves(visitor.token, 'robert@example.test');
    await remove(second.id, contactId);
    // An agent joins the mailbox to Ada, who goes by her own address.
    const mailbox = await h.support.store.createContact(
      { name: null, email: 'bob@example.test' },
      { channel: 'email', externalId: 'bob@example.test', verified: true }
    );
    await h.support.store.mergeContacts(await contactOf(first.id), mailbox.id);
    await agent('POST', `conversations/${first.id}/merge`, {
      targetId: second.id,
    });
    expect(await reads(ada, second.id)).toBe(200);
    expect(await reads(as(visitor.token), second.id)).toBe(404);

    await h.support.store.deleteConversations([visitor.id, first.id]);
    expect(await reads(ada, await moveInstall())).toBe(200);
  });

  it('does not hold for an address that someone removed only ever typed', async () => {
    const typed = { inbox: 'sales', email: 'bob@example.test' };
    const [one, two] = [await open({}, typed), await open({}, typed)];
    const { id } = one;
    await h.update(
      'conversation',
      { id },
      { companyId: await companyOf(bob), sharedWithCompany: true }
    );
    // An agent lets the first browser back in, and keeps the second one out.
    await remove(id, await contactOf(id));
    await add(id, { contactId: await contactOf(id) });
    await remove(id, await contactOf(two.id));
    expect(await reads(as(one.token), id)).toBe(200);
    for (const { token } of [one, two]) {
      await moves(token, 'mallory@example.test');
    }
    expect(await reads(as(one.token), id)).toBe(404);
    expect(await reads(as(two.token), id)).toBe(404);
    expect(await reads(bob, id)).toBe(200);
  });

  it('does not take the customer for whoever had the address before on import either', async () => {
    const { id } = await open();
    const visitor = await confirmed('bob@example.test');
    const contactId = await contactOf(visitor.id);
    await add(id, { contactId });
    await remove(id, contactId);
    await moves(visitor.token, 'robert@example.test');
    const mailbox = await h.support.store.createContact(
      { name: null, email: 'bob@example.test' },
      { channel: 'email', externalId: 'bob@example.test', verified: true }
    );
    await h.support.store.mergeContacts(await contactOf(id), mailbox.id);
    await h.support.store.deleteConversations([visitor.id]);
    const copy = await moveInstall();
    expect(await reads(ada, copy)).toBe(200);
    expect(
      (await h.find('participant', { conversationId: copy }))
        .map(r => r.removedAt && r.email)
        .sort()
    ).toEqual(['bob@example.test', 'robert@example.test']);
  });

  it('keeps out both addresses when two removed contacts turn out to be one person', async () => {
    for (const user of ['ada', 'bob', 'robert', 'cleo']) {
      h.addUser(user, { orgs: [orgA] });
    }
    const { id } = await open(ada, { orgId: orgA.id, sharedWithCompany: true });
    const ids: string[] = [];
    for (const email of ['bob@example.test', 'robert@example.test']) {
      await add(id, { email });
      ids.push(await personId(id, email));
      await remove(id, ids.at(-1) ?? '');
    }
    await h.support.store.mergeContacts(ids[0] ?? '', ids[1] ?? '');
    expect(await reads(bob, id)).toBe(404);
    expect(await reads({ user: 'robert' }, id)).toBe(404);
    expect(await reads({ user: 'cleo' }, id)).toBe(200);
  });

  it('keeps someone removed from the source out of the target their company shares', async () => {
    h.addUser('cleo', { orgs: [orgA] });
    h.addUser('ada', { orgs: [orgA] });
    const source = await open({ user: 'cleo' });
    await remove(source.id, await contactOf(source.id));
    const target = await open(ada, { orgId: orgA.id, sharedWithCompany: true });
    expect(await reads({ user: 'cleo' }, target.id)).toBe(200);
    expect(
      (
        await agent('POST', `conversations/${source.id}/merge`, {
          targetId: target.id,
        })
      ).status
    ).toBe(200);
    expect(await reads({ user: 'cleo' }, target.id)).toBe(404);
    expect(await reads(ada, target.id)).toBe(200);
  });

  it('survives an export and import, for whoever wrote and for the contact itself', async () => {
    const { id } = await open();
    await add(id, { email: 'bob@example.test' });
    await add(id, { email: 'dan@example.test' });
    await h.call('POST', `widget/conversations/${id}/messages`, {
      ...bob,
      body: { body: 'I am in too' },
    });
    await remove(id, await personId(id, 'bob@example.test'));
    await remove(id, await contactOf(id));
    const copy = await moveInstall();
    expect(await reads(ada, copy)).toBe(404);
    expect(await reads(bob, copy)).toBe(404);
    h.addUser('dan');
    expect(await reads({ user: 'dan' }, copy)).toBe(200);
  });

  it('keeps whoever only typed an address apart from its holder in an export and import', async () => {
    const typed = { inbox: 'sales', email: 'bob@example.test' };
    const { id } = await open({}, typed);
    await add(id, { email: 'bob@example.test' });
    await remove(id, await contactOf(id));
    const copy = await moveInstall();
    expect(await people(copy)).toMatchObject([
      { main: true, email: null, removedAt: expect.any(String) },
      { main: false, email: 'bob@example.test', removedAt: null },
    ]);
    expect(await h.findOne('message', { conversationId: copy })).toMatchObject({
      contactId: await contactOf(copy),
    });
    expect(await reads(bob, copy)).toBe(200);
  });

  it('gives each message back to its author where two of them name one address', async () => {
    const typed = { inbox: 'sales', email: 'bob@example.test' };
    const { id } = await open({}, typed);
    await add(id, { email: 'bob@example.test' });
    await h.call('POST', `widget/conversations/${id}/messages`, {
      ...bob,
      body: { body: 'I am in too' },
    });
    await remove(id, await contactOf(id));
    const copy = await moveInstall();
    const [opener, holder] = await people(copy);
    const written = await h.find('message', { conversationId: copy });
    expect(Object.fromEntries(written.map(m => [m.body, m.contactId]))).toEqual(
      { Hello: opener?.id, 'I am in too': holder?.id }
    );
  });

  it('gives the first message back to who wrote it, also after a merge put it first', async () => {
    const source = await open(bob, { body: 'Before' });
    const target = await open(ada, { body: 'After' });
    await agent('POST', `conversations/${source.id}/merge`, {
      targetId: target.id,
    });
    await h.support.store.deleteConversations([source.id]);
    const copy = await moveInstall();
    const written = await h.find('message', { conversationId: copy });
    const byBob = (await people(copy)).find(
      p => p.email === 'bob@example.test'
    );
    expect(Object.fromEntries(written.map(m => [m.body, m.contactId]))).toEqual(
      { Before: byBob?.id, After: await contactOf(copy) }
    );
  });

  it('removes one contact on import where the customer gave no address', async () => {
    const { id } = await open();
    // An account whose host names no address.
    await h.update('contact', { id: await contactOf(id) }, { email: null });
    await remove(id, await contactOf(id));
    const copy = await moveInstall();
    expect(await people(copy)).toMatchObject([
      { main: true, email: null, removedAt: expect.any(String) },
    ]);
  });

  it('carries the address someone was removed by through an export and import', async () => {
    const visitor = await confirmed('bob@example.test');
    const { id } = await open();
    const contactId = await contactOf(visitor.id);
    await add(id, { contactId });
    await remove(id, contactId);
    await moves(visitor.token, 'robert@example.test');
    await h.support.store.deleteConversations([visitor.id]);
    const copy = await moveInstall();
    await h.update(
      'conversation',
      { id: copy },
      {
        companyId: await companyOf(bob, { user: 'robert' }),
        sharedWithCompany: true,
      }
    );
    expect(await reads(bob, copy)).toBe(404);
    expect(await reads({ user: 'robert' }, copy)).toBe(404);
    expect(await reads({ user: 'cleo' }, copy)).toBe(200);
  });
});

describe('adding someone back', () => {
  it('lifts the removal for the contact it is filed under and for an address, without another mail', async () => {
    const { id } = await open();
    await add(id, { email: 'bob@example.test' });
    const [contact, invited] = [
      await contactOf(id),
      await personId(id, 'bob@example.test'),
    ];
    await h.runDueJobs();
    h.emails.length = 0;
    for (const person of [contact, invited]) {
      await remove(id, person);
      await add(id, { contactId: person });
    }
    expect(await reads(ada, id)).toBe(200);
    expect(await reads(bob, id)).toBe(200);
    expect((await people(id)).map(p => p.removedAt)).toEqual([null, null]);
    await h.runDueJobs();
    expect(sent('customer-added')).toEqual([]);
  });
});

describe('adding someone by address', () => {
  it('opens it to the account whose address the host vouches for, and to no other', async () => {
    const { id } = await open();
    await add(id, { email: ' Bob@Example.test ', name: 'Bob' });
    expect(await people(id)).toMatchObject([
      { main: true },
      { name: 'Bob', email: 'bob@example.test', main: false },
    ]);
    h.addUser('eve', { email: 'bob@example.test', emailVerified: false });
    expect(await reads({ user: 'eve' }, id)).toBe(404);
    expect(await lists({ user: 'eve' })).toEqual([]);
    // Nobody here has heard of Bob's account before.
    expect(await lists(bob)).toEqual([id]);
    expect(
      (
        await h.call('POST', `widget/conversations/${id}/messages`, {
          ...bob,
          body: { body: 'Thanks for adding me' },
        })
      ).status
    ).toBe(201);
    expect(await people(id)).toHaveLength(2);
  });

  it('moves nothing else to them, and an earlier unsigned mail does not stand in the way', async () => {
    await h.support.handleInbound(mail({ verified: false, text: 'Forged' }));
    const forged = (await h.find('conversation'))[0]?.id as string;
    const { id } = await open();
    await add(id, { email: 'bob@example.test' });
    expect(await lists(bob)).toEqual([id]);
    expect(await reads(bob, forged)).toBe(404);
  });

  it('never lets in the browser of someone who only typed the address', async () => {
    const typed = await open({}, { inbox: 'sales', email: 'bob@example.test' });
    const { id } = await open();
    await add(id, { contactId: await contactOf(typed.id) });
    expect(await reads(as(typed.token), id)).toBe(404);
    expect(await reads(bob, id)).toBe(200);
  });

  it('tells them where to read it, with no word of what it is about, once and only while they are on it', async () => {
    const { id, reference } = await open(ada, { subject: 'Contract with Zed' });
    await add(id, { email: 'bob@example.test' });
    await add(id, { email: 'bob@example.test' });
    await add(id, { email: 'dan@example.test' });
    await remove(id, await personId(id, 'dan@example.test'));
    await h.runDueJobs();
    expect(sent('customer-added')).toEqual([
      {
        kind: 'customer-added',
        to: 'bob@example.test',
        locale: 'en',
        reference,
        teamName: 'The Acme team',
        url: `${WIDGET_URL}&helpdesk=${id}`,
        needsAccount: true,
        replyTo: `support+${reference}@devguard.test`,
      },
    ]);
    const { events } = (await agent('GET', `conversations/${id}`)).data;
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: 'email.sent',
        data: { kind: 'customer-added', to: ['bob@example.test'] },
      })
    );
    // An inbox that names no page has nothing to link to.
    const quiet = await open({}, { inbox: 'quiet', email: 'eve@example.test' });
    await add(quiet.id, { email: 'bob@example.test' });
    await h.runDueJobs();
    expect(sent('customer-added')).toHaveLength(1);
  });

  it('tells them although their contact was merged into another meanwhile', async () => {
    const { id } = await open();
    await add(id, { email: 'dan@example.test' });
    const other = await h.support.store.createContact({
      name: 'Dan',
      email: 'daniel@example.test',
    });
    await h.support.store.mergeContacts(
      other.id,
      await personId(id, 'dan@example.test')
    );
    await h.runDueJobs();
    expect(sent('customer-added').map(m => m.to)).toEqual([
      'daniel@example.test',
    ]);
  });

  it('refuses a blocked address or contact, and what is no address', async () => {
    const { id } = await open();
    const other = await open(bob);
    const blocked = await contactOf(other.id);
    await agent('PATCH', `contacts/${blocked}`, { blocked: true });
    expect((await add(id, { contactId: blocked })).status).toBe(404);
    expect((await add(id, { email: 'bob@example.test' })).status).toBe(404);
    expect((await add(id, { email: 'not an address' })).status).toBe(400);
    expect(await people(id)).toHaveLength(1);
  });
});

describe('an invitation for someone without an account', () => {
  const invite = async (id: string, email = 'dan@example.test') => {
    await add(id, { email });
    await h.runDueJobs();
    const added = sent('customer-added').at(-1);
    return {
      needsAccount: added?.needsAccount,
      invitation: new URL(added?.url ?? '').searchParams.get('helpdesk-invite'),
    };
  };
  const accept = (conversation: string, invitation: string, who: Who = {}) =>
    h.call('POST', 'widget/invitation', {
      ...who,
      body: { conversation, invitation },
    });

  it('opens the conversation with a code sent to the invited address, and to nobody before that', async () => {
    const { id } = await open(
      {},
      { inbox: 'sales', email: 'carol@example.test' }
    );
    const { needsAccount, invitation } = await invite(id);
    expect(needsAccount).toBe(false);
    h.emails.length = 0;
    const res = await accept(id, invitation ?? '');
    expect(res).toMatchObject({ status: 200, data: { inbox: 'sales' } });
    const browser = as(res.data.visitorToken);
    const session = async () =>
      (await h.call('GET', 'widget/session?inbox=sales', browser)).data;
    // The link may have been passed on, so nothing says whom it is for.
    expect(JSON.stringify([res.data, await session()])).not.toContain('dan@');
    expect(await reads(browser, id)).toBe(404);
    await h.runDueJobs();
    expect(h.emails).toMatchObject([
      { kind: 'customer-code', to: 'dan@example.test' },
    ]);
    const [code] = sent('customer-code');
    await h.call('POST', 'widget/code/confirm', {
      ...browser,
      body: { inbox: 'sales', code: code?.code },
    });
    expect(await reads(browser, id)).toBe(200);
    expect(await lists(browser)).toEqual([id]);
    expect((await session()).email).toBe('dan@example.test');
  });

  it('leaves alone the visitor who opens the link in a browser of their own', async () => {
    const { id } = await open(
      {},
      { inbox: 'sales', email: 'carol@example.test' }
    );
    const { invitation } = await invite(id);
    const eve = await confirmed('eve@example.test');
    const res = await accept(id, invitation ?? '', as(eve.token));
    expect(res.data.visitorToken).not.toBe(eve.token);
    expect(await lists(as(eve.token))).toEqual([eve.id]);
    expect(await h.count('contact', { email: 'eve@example.test' })).toBe(1);
  });

  it('takes the link for 30 days', async () => {
    const { id } = await open(
      {},
      { inbox: 'sales', email: 'carol@example.test' }
    );
    const invitation = (await invite(id)).invitation ?? '';
    vi.useFakeTimers({ toFake: ['Date'] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(Date.now() + 29 * DAY);
    expect((await accept(id, invitation)).status).toBe(200);
    vi.setSystemTime(Date.now() + 2 * DAY);
    h.emails.length = 0;
    expect((await accept(id, invitation)).status).toBe(404);
    await h.runDueJobs();
    expect(sent('customer-code')).toEqual([]);
  });

  it('answers alike, and sends nothing, for a link that is forged, of another conversation or of someone removed', async () => {
    const { id } = await open(
      {},
      { inbox: 'sales', email: 'carol@example.test' }
    );
    const other = await open(
      {},
      { inbox: 'sales', email: 'carol@example.test' }
    );
    const invitation = (await invite(id)).invitation ?? '';
    await add(other.id, { email: 'dan@example.test' });
    const [expires, signature] = invitation.split('.');
    await h.runDueJobs();
    h.emails.length = 0;
    const answers = [
      await accept(id, `${expires}.${'A'.repeat(43)}`),
      await accept(id, `${Number(expires) + 1}.${signature}`),
      await accept(id, `1.${signature}`),
      await accept(id, ''),
      await accept(other.id, invitation),
      await accept('00000000-0000-4000-8000-000000000000', invitation),
    ];
    await remove(id, await personId(id, 'dan@example.test'));
    answers.push(await accept(id, invitation));
    for (const { status, data } of answers) {
      expect([status, data]).toEqual([404, { error: 'Not found' }]);
    }
    await h.runDueJobs();
    expect(h.emails).toEqual([]);
  });

  it("offers no code for a signed-in customer's conversation, which only an account opens", async () => {
    const { id } = await open(ada, { inbox: 'sales' });
    const { needsAccount, invitation } = await invite(id);
    expect([needsAccount, invitation]).toEqual([true, null]);
    // Not even to someone who proved the address with a code for something else.
    const dan = await confirmed('dan@example.test');
    expect(await reads(as(dan.token), id)).toBe(404);
    expect(await lists(as(dan.token))).toEqual([dan.id]);
  });
});

describe('replies once the customer was removed', () => {
  it('stop for someone removed by another contact of theirs, and so does their rating', async () => {
    const { id, token } = await open(
      {},
      { inbox: 'sales', email: 'bob@example.test' }
    );
    await add(id, { email: 'bob@example.test' });
    await add(id, { email: 'dan@example.test' });
    const added = (await people(id)).find(
      p => !p.main && p.email === 'bob@example.test'
    );
    await remove(id, added?.id ?? '');
    await h.runDueJobs();
    // The visitor turns out to be the one removed.
    await h.call('POST', 'widget/code/confirm', {
      ...as(token),
      body: { inbox: 'sales', code: sent('customer-code').at(-1)?.code },
    });
    expect(await reads(as(token), id)).toBe(404);
    h.emails.length = 0;
    await agent('POST', `conversations/${id}/messages`, { body: 'Signed.' });
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    await h.runDueJobs();
    expect(sent('customer-reply').map(m => [m.to, m.ratingLinks])).toEqual([
      ['dan@example.test', undefined],
    ]);
  });

  it('go to everyone left whom an agent or a proof vouches for, one mail each, without a rating link', async () => {
    const { id, reference } = await open(ada, { subject: 'Contract' });
    await add(id, { email: 'bob@example.test' });
    await add(id, { email: 'dan@example.test' });
    await h.support.handleInbound(mail(byReference(reference)));
    // Whoever only typed an address, or claims one, is not vouched for.
    h.addUser('eve', { email: 'cleo@example.test', emailVerified: false });
    const eve = await contactOf((await open({ user: 'eve' })).id);
    await h.support.store.addParticipant(id, eve);
    const mailed = async () =>
      (await people(id)).filter(p => p.mailed).map(p => p.email);
    expect(await mailed()).toEqual(['ada@example.test']);
    await remove(id, await contactOf(id));
    expect((await mailed()).sort()).toEqual([
      'bob@example.test',
      'dan@example.test',
    ]);
    h.emails.length = 0;
    await agent('POST', `conversations/${id}/messages`, { body: 'Signed.' });
    await agent('PATCH', `conversations/${id}`, { status: 'resolved' });
    await h.runDueJobs();
    const replies = sent('customer-reply');
    expect(replies.map(m => m.to).sort()).toEqual([
      'bob@example.test',
      'dan@example.test',
    ]);
    for (const reply of replies) {
      expect(reply.ratingLinks).toBeUndefined();
      expect(JSON.stringify(reply)).not.toContain('ada@example.test');
    }
    // Each answers the last mail of their own.
    expect(replies.find(m => m.to.startsWith('bob'))?.inReplyTo).toMatch(
      /^<mail/
    );
    expect(
      replies.find(m => m.to.startsWith('dan'))?.inReplyTo
    ).toBeUndefined();
  });

  it('go to a blocked customer an agent writes to, as the agents see it', async () => {
    const { id } = await open();
    await agent('PATCH', `contacts/${await contactOf(id)}`, { blocked: true });
    expect((await people(id)).map(p => p.mailed)).toEqual([true]);
    await agent('POST', `conversations/${id}/messages`, { body: 'One moment' });
    await h.runDueJobs();
    expect(sent('customer-reply').map(m => m.to)).toEqual(['ada@example.test']);
  });

  it('still go to the customer alone while they are on it', async () => {
    const { id } = await open();
    await add(id, { email: 'bob@example.test' });
    await agent('POST', `conversations/${id}/messages`, { body: 'Answer' });
    await h.runDueJobs();
    expect(sent('customer-reply').map(m => m.to)).toEqual(['ada@example.test']);
  });
});
