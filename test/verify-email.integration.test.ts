import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { HelpdeskEmail, InboundMessage } from '../src';
import { createHarness, HOUR, MINUTE, WWW_ORIGIN } from './harness';

// Every test sends from addresses of its own, so the hourly budget per client
// address stays out of the way of the ones under test.
const h = createHarness({
  anonymousRateLimit: 100,
  inboxes: {
    support: {},
    sales: {
      public: true,
      verifyEmail: true,
      receipt: true,
      allowedOrigins: [WWW_ORIGIN],
    },
    open: { public: true, receipt: true },
  },
});
const orgA = { id: 'org-a', name: 'Org A' };
const EMAIL = 'carol@example.test';

beforeEach(async () => {
  await h.reset();
  h.addUser('agent', { isAgent: true });
});
afterEach(() => vi.useRealTimers());
afterAll(() => h.close());

/** Moves the app's clock on; the database never tells the time. */
const later = (ms: number) =>
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });

type Browser = { token: string; id: string; reference: string };

const as = (browser: { token: string }, ip = '203.0.113.1') => ({
  'x-helpdesk-visitor': browser.token,
  'x-forwarded-for': ip,
});

/** A new browser that writes in under `email`. */
async function write(email = EMAIL, body = 'Pricing?'): Promise<Browser> {
  const res = await h.call('POST', 'widget/conversations', {
    body: { inbox: 'sales', type: 'lead', body, email },
  });
  expect(res.status).toBe(201);
  return { token: res.data.visitorToken, ...res.data.conversation };
}

const codes = () =>
  h.emails.filter(
    (m): m is Extract<HelpdeskEmail, { kind: 'customer-code' }> =>
      m.kind === 'customer-code'
  );

/** Runs the jobs and returns the last code sent to `email`. */
async function codeTo(email = EMAIL) {
  await h.runDueJobs();
  const code = codes()
    .filter(m => m.to === email)
    .at(-1)?.code;
  if (!code) throw new Error(`no code was sent to ${email}`);
  return code;
}

const send = (browser: { token: string }, email?: string, ip?: string) =>
  h.call('POST', 'widget/code', {
    headers: as(browser, ip),
    body: { inbox: 'sales', email },
  });

const confirm = (browser: { token: string }, code: string, email?: string) =>
  h.call('POST', 'widget/code/confirm', {
    headers: as(browser),
    body: { inbox: 'sales', code, email },
  });

async function confirmed(email = EMAIL, body?: string) {
  // Codes for other browsers leave first: jobs due together run in any order.
  await h.runDueJobs();
  const browser = await write(email, body);
  expect((await confirm(browser, await codeTo(email))).status).toBe(200);
  return browser;
}

const session = async (browser: { token: string }, inbox = 'sales') =>
  (
    await h.call('GET', `widget/session?inbox=${inbox}`, {
      headers: as(browser),
    })
  ).data;

const listed = async (browser: { token: string }) =>
  (await session(browser)).conversations
    .map((c: { preview: string }) => c.preview)
    .sort();

const opens = async (browser: { token: string }, id: string) =>
  (await h.call('GET', `widget/conversations/${id}`, { headers: as(browser) }))
    .status === 200;

const mail = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: `<${Math.random()}@mail.test>`,
  from: { address: EMAIL, name: 'Carol' },
  to: ['support@devguard.test'],
  subject: 'Re: Pricing',
  text: 'A reply',
  references: [],
  verified: true,
  automated: false,
  attachments: [],
  ...overrides,
});

const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

describe('confirming an address', () => {
  it('sends a code with the first message, without the visitor’s words in it', async () => {
    const browser = await write();
    expect(await session(browser)).toMatchObject({
      email: EMAIL,
      verify: { confirmed: false, pending: true },
    });
    await h.runDueJobs();
    expect(codes()).toEqual([
      {
        kind: 'customer-code',
        to: EMAIL,
        locale: 'en',
        code: expect.stringMatching(/^\d{6}$/),
      },
    ]);
  });

  it('counts what the browser wrote as verified, before and after', async () => {
    const browser = await confirmed();
    await h.call('POST', `widget/conversations/${browser.id}/messages`, {
      headers: as(browser),
      body: { body: 'One more thing' },
    });
    expect((await session(browser)).verify).toMatchObject({ confirmed: true });
    const messages = await h.find('message', { conversationId: browser.id });
    expect(messages.map(m => m.verified)).toEqual([true, true]);

    const seen = await h.call('GET', `agent/conversations/${browser.id}`, {
      user: 'agent',
    });
    expect(seen.data.contact.verified).toBe(true);
    await h.call('POST', `agent/conversations/${browser.id}/messages`, {
      user: 'agent',
      body: { body: 'Hello', internal: false },
    });
    await h.runDueJobs();
    expect(h.emails.find(m => m.kind === 'customer-reply')).toMatchObject({
      subject: 'Pricing?',
    });
  });

  it('shows the conversations confirmed in one browser in a second, and keeps the first signed in', async () => {
    const first = await confirmed(EMAIL, 'From the laptop');
    const second = await write(EMAIL, 'From the phone');
    expect(await listed(second)).toEqual(['From the phone']);

    expect((await confirm(second, await codeTo())).status).toBe(200);

    const both = ['From the laptop', 'From the phone'];
    expect(await listed(second)).toEqual(both);
    expect(await listed(first)).toEqual(both);
    expect(await opens(second, first.id)).toBe(true);
    expect(await h.count('contact', { email: EMAIL })).toBe(1);
  });

  it('opens what signed email from the address started', async () => {
    await h.support.handleInbound(mail({ subject: 'By mail', text: 'Mailed' }));
    const browser = await confirmed();
    expect(await listed(browser)).toEqual(['Mailed', 'Pricing?']);
  });

  it('keeps the conversations in the browser after a signed email reply', async () => {
    const browser = await confirmed();
    await h.support.handleInbound(
      mail({
        to: [`support+${browser.reference}@devguard.test`],
        text: 'Answered by mail',
      })
    );
    expect(await listed(browser)).toEqual(['Answered by mail']);
    const thread = await h.call('GET', `widget/conversations/${browser.id}`, {
      headers: as(browser),
    });
    expect(thread.data.messages.map((m: { own: boolean }) => m.own)).toEqual([
      true,
      true,
    ]);
  });

  it('works from another origin with the token in its header', async () => {
    const browser = await write();
    const code = await codeTo();
    const headers = { ...as(browser), origin: WWW_ORIGIN };
    const res = await h.call('POST', 'widget/code/confirm', {
      headers,
      body: { inbox: 'sales', code },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(WWW_ORIGIN);
    const renamed = await h.call('PATCH', 'widget/contact', {
      headers,
      body: { inbox: 'sales', name: 'Carol Ng' },
    });
    expect(renamed.status).toBe(200);
    expect(await session(browser)).toMatchObject({ name: 'Carol Ng' });
  });
});

describe('what a code never opens', () => {
  async function openAs(user: string, body: string, extra = {}) {
    const res = await h.call('POST', 'widget/conversations', {
      user,
      body: { inbox: 'support', type: 'question', body, ...extra },
    });
    expect(res.status).toBe(201);
    return res.data.conversation as { id: string; reference: string };
  }

  it('a signed-in customer’s conversations, nor their company’s', async () => {
    h.addUser('carol', { email: EMAIL, orgs: [orgA] });
    h.addUser('bob', { orgs: [orgA] });
    const shared = { orgId: orgA.id, sharedWithCompany: true };
    const theirs = [
      await openAs('carol', 'Private'),
      await openAs('carol', 'Shared', shared),
      await openAs('bob', 'A colleague’s', shared),
    ];
    const browser = await confirmed();
    const again = await confirmed(EMAIL, 'From the phone');

    for (const b of [browser, again]) {
      expect(await listed(b)).toEqual(['From the phone', 'Pricing?']);
      for (const { id } of theirs) expect(await opens(b, id)).toBe(false);
    }
    const mine = await h.call('GET', 'widget/session', { user: 'carol' });
    expect(mine.data.conversations).toHaveLength(3);
  });

  it('a signed-in customer’s conversation the address only takes part in', async () => {
    h.addUser('carol', { email: EMAIL, emailVerified: false });
    const theirs = await openAs('carol', 'Private');
    // Proves the address as a contact of its own and adds it to the thread.
    await h.support.handleInbound(
      mail({ to: [`support+${theirs.reference}@devguard.test`] })
    );
    expect(await h.count('participant')).toBe(1);

    const browser = await confirmed();
    expect(await listed(browser)).toEqual(['Pricing?']);
    expect(await opens(browser, theirs.id)).toBe(false);
  });

  it('anything, once the address signs up with the host', async () => {
    const browser = await confirmed();
    h.addUser('carol', { email: EMAIL });
    await openAs('carol', 'Private');

    expect(await listed(browser)).toEqual([]);
    expect(await opens(browser, browser.id)).toBe(false);
    const mine = await h.call('GET', 'widget/session', { user: 'carol' });
    expect(mine.data.conversations).toHaveLength(2);
  });

  it('anything of a signed-in customer an agent merges the visitor into', async () => {
    h.addUser('carol', { email: EMAIL });
    await openAs('carol', 'Private');
    const browser = await confirmed();
    const contacts = await h.find('identity', { channel: 'host' });
    const visitor = await h.findOne('conversation', { id: browser.id });
    await h.call('POST', `agent/contacts/${contacts[0]?.contactId}/merge`, {
      user: 'agent',
      body: { sourceId: visitor?.contactId },
    });
    expect(await listed(browser)).toEqual([]);
  });

  it('what someone else started under the address and never confirmed', async () => {
    const stranger = await write(EMAIL, 'Not Carol');
    const browser = await confirmed();
    expect(await listed(browser)).toEqual(['Pricing?']);
    expect(await opens(browser, stranger.id)).toBe(false);
    expect(await listed(stranger)).toEqual(['Not Carol']);
    expect(await opens(stranger, browser.id)).toBe(false);
  });

  it('a signed email reply does not merge a confirmed visitor into the customer who holds the address', async () => {
    h.addUser('carol', { email: EMAIL });
    await openAs('carol', 'Private');
    const browser = await confirmed();
    await h.support.handleInbound(
      mail({ to: [`support+${browser.reference}@devguard.test`] })
    );
    expect(await listed(browser)).toEqual(['A reply']);
    const mine = await h.call('GET', 'widget/session', { user: 'carol' });
    expect(mine.data.conversations).toHaveLength(1);
  });
});

describe('codes that are refused', () => {
  const unconfirmed = async (browser: Browser) =>
    expect((await session(browser)).verify.confirmed).toBe(false);

  it('a wrong one', async () => {
    const browser = await write();
    const res = await confirm(browser, wrong(await codeTo()));
    expect(res).toMatchObject({ status: 400, data: { error: 'Wrong code' } });
    await unconfirmed(browser);
  });

  it('one that expired, though it works for ten minutes at least', async () => {
    const browser = await write();
    const code = await codeTo();
    later(21 * MINUTE);
    const res = await confirm(browser, code);
    expect(res).toMatchObject({ status: 410, data: { error: 'Code expired' } });
    await unconfirmed(browser);

    later(-11 * MINUTE);
    expect((await confirm(browser, code)).status).toBe(200);
  });

  it('one for another address or another browser', async () => {
    const browser = await write();
    const code = await codeTo();
    const other = await write();
    expect((await confirm(browser, code, 'dan@example.test')).status).toBe(410);
    await send(browser, 'dan@example.test');
    expect((await confirm(browser, code, 'dan@example.test')).status).toBe(400);
    expect((await confirm(other, code)).status).toBe(400);
    await unconfirmed(browser);
    await unconfirmed(other);
  });

  it('the right one after too many guesses', async () => {
    const browser = await write();
    const code = await codeTo();
    for (let i = 0; i < 5; i++) {
      expect((await confirm(browser, wrong(code))).status).toBe(400);
    }
    expect((await confirm(browser, code)).status).toBe(429);
    await unconfirmed(browser);
  });

  it('guesses for one address from many browsers', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const browser = await write();
      const code = await codeTo();
      for (let n = 0; n < (i < 4 ? 5 : 1); n++) {
        statuses.push(
          (await confirm(browser, i < 4 ? wrong(code) : code)).status
        );
      }
    }
    expect(statuses).toEqual([...Array(20).fill(400), 429]);
  });

  it('any without the visitor token, or from a signed-in customer', async () => {
    const body = { inbox: 'sales', code: '123456' };
    h.addUser('carol');
    for (const options of [{ body }, { body, user: 'carol' }]) {
      expect(
        (await h.call('POST', 'widget/code/confirm', options)).status
      ).toBe(401);
    }
  });
});

describe('sending codes', () => {
  it('stops at the limit for one mailbox, whatever address it comes from and whatever its tag', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const browser = await write(`visitor-${i}@example.test`);
      const res = await send(
        browser,
        `victim+${i}@example.test`,
        `10.0.0.${i}`
      );
      statuses.push(res.status);
    }
    await h.runDueJobs();
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429, 429]);
    expect(codes().filter(m => m.to.startsWith('victim'))).toHaveLength(5);
  });

  it('stops at the limit for one visitor, and leaves the address as it was', async () => {
    const browser = await write();
    for (let i = 0; i < 4; i++) {
      expect((await send(browser, `a${i}@example.test`)).status).toBe(200);
    }
    expect((await send(browser, 'last@example.test')).status).toBe(429);
    expect((await session(browser)).email).toBe('a3@example.test');
  });

  it('still takes the message of someone whose address is over its limit', async () => {
    for (let i = 0; i < 6; i++) await write();
    await h.runDueJobs();
    expect(codes()).toHaveLength(5);
    expect(await h.count('conversation')).toBe(6);
  });

  it('answers for a blocked address as for any other, and sends nothing', async () => {
    const contact = await h.support.store.createContact({
      email: 'blocked@example.test',
    });
    await h.support.store.updateContact(contact.id, { blocked: true });
    const browser = await write();
    const free = await send(browser, 'free@example.test');
    const blocked = await send(browser, 'blocked@example.test');
    expect([blocked.status, blocked.data]).toEqual([free.status, free.data]);
    expect((await session(browser)).verify).toEqual({
      confirmed: false,
      pending: true,
    });
    await h.runDueJobs();
    expect(codes()).toEqual([]);
  });

  it('does not let a blocked visitor move off the address they were blocked with', async () => {
    const browser = await write();
    const row = await h.findOne('conversation', { id: browser.id });
    await h.support.store.updateContact(row?.contactId ?? '', {
      blocked: true,
    });
    expect((await send(browser, 'fresh@example.test')).status).toBe(200);
    expect(await h.support.store.isEmailBlocked(EMAIL)).toBe(true);
    expect(await h.support.store.isEmailBlocked('fresh@example.test')).toBe(
      false
    );
    await h.runDueJobs();
    expect(codes()).toEqual([]);
  });

  it('drops a code nobody waits for any more', async () => {
    await write();
    later(3 * HOUR);
    await h.runDueJobs();
    expect(codes()).toEqual([]);
  });
});

describe('changing the address', () => {
  it('takes a code for the new one even when it is asked for while the old one is being confirmed', async () => {
    const mine = await confirmed(EMAIL, 'Mine');
    const [contact] = await h.find('contact', { email: EMAIL });
    // What a request does that still saw this browser as unconfirmed.
    await h.support.store.replaceTypedEmail(
      String(contact?.id),
      'dan@example.test'
    );
    expect(await h.find('contact')).toEqual([
      expect.objectContaining({ email: EMAIL }),
    ]);
    expect(await listed(mine)).toEqual(['Mine']);
  });

  it('corrects a typo at once while nothing is confirmed', async () => {
    const browser = await write('carol@exmaple.test');
    expect((await send(browser, 'Carol@Example.test')).status).toBe(200);
    expect(await session(browser)).toMatchObject({
      email: EMAIL,
      verify: { confirmed: false, pending: true },
    });
    const code = await codeTo();
    expect(codes().map(m => m.to)).toEqual([EMAIL]);
    expect((await confirm(browser, code)).status).toBe(200);
  });

  it('keeps a confirmed address until the new one is confirmed, then lets go of it', async () => {
    const browser = await confirmed();
    const next = 'carol@new.test';
    expect((await send(browser, next)).status).toBe(200);
    expect(await session(browser)).toMatchObject({
      email: EMAIL,
      verify: { confirmed: true },
    });
    expect((await confirm(browser, await codeTo(next), next)).status).toBe(200);
    expect(await session(browser)).toMatchObject({
      email: next,
      verify: { confirmed: true },
    });

    // Whoever has the old mailbox now starts from nothing.
    const successor = await confirmed(EMAIL, 'New here');
    expect(await listed(successor)).toEqual(['New here']);
    expect(await listed(browser)).toEqual(['Pricing?']);
  });

  it('joins what the new address had confirmed before', async () => {
    const work = await confirmed('carol@work.test', 'From work');
    const home = await confirmed(EMAIL, 'From home');
    await send(home, 'carol@work.test');
    const code = await codeTo('carol@work.test');
    expect((await confirm(home, code, 'carol@work.test')).status).toBe(200);
    const both = ['From home', 'From work'];
    expect(await listed(home)).toEqual(both);
    expect(await listed(work)).toEqual(both);
  });

  it('does not take along another browser that proved only the old address', async () => {
    const shared = 'team@example.test';
    const mine = await confirmed(shared, 'Mine');
    const colleague = await confirmed(shared, 'A colleague’s');
    expect(await listed(colleague)).toEqual(['A colleague’s', 'Mine']);
    await confirmed(EMAIL, 'Private');

    await send(mine, EMAIL);
    expect((await confirm(mine, await codeTo(), EMAIL)).status).toBe(200);

    expect(await listed(mine)).toContain('Private');
    expect(await listed(colleague)).toEqual([]);
  });
});

describe('the receipt', () => {
  const receipts = () => h.emails.filter(m => m.kind === 'customer-receipt');

  it('waits for the confirmation, and goes out for each open message once', async () => {
    const browser = await write();
    const code = await codeTo();
    expect(receipts()).toEqual([]);

    await confirm(browser, code);
    await h.runDueJobs();
    expect(receipts()).toMatchObject([
      { to: EMAIL, reference: browser.reference },
    ]);

    await h.call('POST', 'widget/conversations', {
      headers: as(browser),
      body: { inbox: 'sales', type: 'lead', body: 'Again', email: EMAIL },
    });
    await h.runDueJobs();
    expect(receipts()).toHaveLength(2);
    expect(codes()).toHaveLength(1);
  });

  it('goes out at once from an inbox that confirms nothing', async () => {
    await h.call('POST', 'widget/conversations', {
      body: { inbox: 'open', type: 'lead', body: 'Hi', email: EMAIL },
    });
    await h.runDueJobs();
    expect(receipts()).toHaveLength(1);
  });
});

describe('with the option off', () => {
  it('has no routes, sends no code and says nothing in the session', async () => {
    const res = await h.call('POST', 'widget/conversations', {
      body: { inbox: 'open', type: 'lead', body: 'Hi', email: EMAIL },
    });
    const browser = { token: res.data.visitorToken as string };
    for (const [method, path, body] of [
      ['POST', 'widget/code', {}],
      ['POST', 'widget/code/confirm', { code: '123456' }],
      ['PATCH', 'widget/contact', { name: 'Carol' }],
    ] as const) {
      for (const inbox of ['open', 'support', 'nope', 'constructor']) {
        const { status } = await h.call(method, path, {
          headers: as(browser),
          body: { ...body, inbox },
        });
        expect([path, inbox, status]).toEqual([path, inbox, 404]);
      }
    }
    await h.runDueJobs();
    expect(codes()).toEqual([]);
    expect((await session(browser, 'open')).verify).toBeNull();
  });

  it('stays out of the way of signed-in customers', async () => {
    h.addUser('carol', { email: EMAIL });
    const res = await h.call('POST', 'widget/conversations', {
      user: 'carol',
      body: { inbox: 'sales', type: 'lead', body: 'Hi' },
    });
    expect(res.status).toBe(201);
    await h.runDueJobs();
    expect(h.emails.filter(m => m.to === EMAIL).map(m => m.kind)).toEqual([
      'customer-receipt',
    ]);
    const own = await h.call('GET', 'widget/session?inbox=sales', {
      user: 'carol',
    });
    expect(own.data.verify).toBeNull();
  });
});
