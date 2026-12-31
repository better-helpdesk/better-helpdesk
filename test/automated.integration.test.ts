import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  type AutomatedMessage,
  exportConversations,
  type HelpdeskEvent,
  importConversations,
} from '../src';
import { resolveConfig } from '../src/config';
import { createStore } from '../src/db/store';
import { createHarness, DAY } from './harness';

const events: HelpdeskEvent[] = [];
/** What the host does with an event, where a test sets it. */
let onEvent: ((event: HelpdeskEvent) => Promise<void>) | undefined;
const asked: string[] = [];
const transcripts: string[] = [];
const GREETING = 'Questions about a plan? A person answers here.';
const h = createHarness({
  inboxes: {
    support: {},
    sales: { public: true },
  },
  sla: {
    tiers: {
      slow: { targets: { normal: { respond: 8 } } },
      fast: { targets: { normal: { respond: 1 } } },
    },
  },
  resolveTier: async ({ email }) => {
    asked.push(email ?? 'nobody');
    return email?.endsWith('@slow.test') ? 'slow' : 'fast';
  },
  async onEvent(event) {
    events.push(event);
    await onEvent?.(event);
  },
  ai: {
    async generate({ prompt, schema }) {
      transcripts.push(prompt);
      const answers = [
        { duplicates: [] },
        { type: 'question', priority: 'normal', title: 'T', summary: 'S' },
        { reply: 'Draft' },
      ];
      return answers.map(a => schema.safeParse(a)).find(r => r.success)
        ?.data as never;
    },
  },
  automatedMessages: [
    {
      id: 'pricing-greeting',
      on: { page: { path: /^\/(de\/)?pricing\/?$/i, afterSeconds: 20 } },
      who: ['anonymous', 'email', 'confirmed'],
      inboxes: ['sales'],
      text: { en: GREETING, de: 'Fragen zu einem Abo?' },
      once: 'person',
    },
    {
      id: 'slow-export',
      on: { event: 'export-failed' },
      tiers: ['slow'],
      inboxes: ['support'],
      text: { en: 'Did the export stop? Tell us which one.' },
      once: { days: 30 },
    },
    {
      id: 'faster-tier',
      on: 'message',
      tiers: ['slow'],
      written: { max: 1 },
      text: { en: 'On the fast plan we answer within an hour.' },
      once: 'conversation',
    },
    {
      id: 'monthly-tip',
      on: 'message',
      tiers: ['slow'],
      written: { min: 2 },
      text: { en: 'The status page has the latest.' },
      once: { days: 30 },
    },
    {
      id: 'sales-hours',
      on: 'message',
      who: ['signed-in'],
      inboxes: ['sales'],
      text: { en: 'Sales is here on weekdays.' },
      once: 'conversation',
    },
  ],
});

const START = new Date('2026-10-20T10:00:00Z');
const go = (ms: number) => vi.setSystemTime(START.getTime() + ms);

beforeEach(async () => {
  await h.reset();
  events.length = 0;
  onEvent = undefined;
  asked.length = 0;
  transcripts.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  go(0);
  h.addUser('ada', { email: 'ada@slow.test' });
  h.addUser('sol', { email: 'sol@slow.test' });
  h.addUser('fay', { email: 'fay@fast.test' });
  h.addUser('agent', { isAgent: true });
});
afterEach(() => vi.useRealTimers());
afterAll(() => h.close());

type Caller = { user?: string; headers?: Record<string, string> };

const session = async (inbox: string, caller: Caller = {}, locale = 'en') =>
  (
    await h.call(
      'GET',
      `widget/session?inbox=${inbox}&locale=${locale}`,
      caller
    )
  ).data;
const offered = async (inbox: string, caller?: Caller) =>
  (await session(inbox, caller)).prompts.map((p: { id: string }) => p.id);

async function open(
  inbox: string,
  {
    prompt,
    email = 'eve@fast.test',
    ...caller
  }: Caller & { prompt?: unknown; email?: string } = {},
  body = 'How do I export?'
) {
  const res = await h.call('POST', 'widget/conversations', {
    ...caller,
    body: {
      inbox,
      type: 'question',
      body,
      ...(caller.user ? {} : { email }),
      prompt,
    },
  });
  expect(res.status).toBe(201);
  return res.data as { conversation: { id: string }; visitorToken?: string };
}

const said = async (conversationId: string) =>
  (
    await h.find(
      'message',
      { conversationId },
      { orderBy: { createdAt: 'asc' } }
    )
  ).map(m => [m.automation ?? m.authorType, m.body]);

describe('a prompt on a page', () => {
  it('is offered with its page and text to whom it is for, and to nobody else', async () => {
    expect((await session('sales')).prompts).toEqual([
      {
        id: 'pricing-greeting',
        text: GREETING,
        lang: 'en',
        token: expect.any(String),
        once: 'person',
        on: {
          page: {
            path: { source: '^\\/(de\\/)?pricing\\/?$', flags: 'i' },
            afterSeconds: 20,
          },
        },
      },
    ]);
    expect((await session('sales', {}, 'de')).prompts[0]).toMatchObject({
      text: 'Fragen zu einem Abo?',
      lang: 'de',
    });
    // No Italian text: English, and marked as that.
    expect((await session('sales', {}, 'it')).prompts[0]).toMatchObject({
      text: GREETING,
      lang: 'en',
    });
    expect(await offered('sales', { user: 'ada' })).toEqual([]);
    expect(await offered('support', { user: 'ada' })).toEqual(['slow-export']);
    expect(await offered('support', { user: 'fay' })).toEqual([]);
    expect(await offered('support', { user: 'agent' })).toEqual([]);
    // A visitor could not answer on an inbox for signed-in customers.
    expect(await offered('support')).toEqual([]);
  });

  it('asks the host for a tier only when a rule goes by one', async () => {
    await session('sales');
    expect(asked).toEqual([]);
    await session('support', { user: 'ada' });
    expect(asked).toEqual(['ada@slow.test']);
  });

  it('starts the conversation it is answered in, which agents see only then', async () => {
    const [prompt] = (await session('sales')).prompts;
    expect(await h.count('conversation')).toBe(0);

    const { conversation, visitorToken } = await open(
      'sales',
      { prompt },
      'Which plan has SSO?'
    );
    expect(await said(conversation.id)).toEqual([
      ['pricing-greeting', GREETING],
      ['contact', 'Which plan has SSO?'],
    ]);
    const row = await h.findOne('conversation', { id: conversation.id });
    expect(row).toMatchObject({
      status: 'open',
      firstRespondedAt: null,
      subject: 'Which plan has SSO?',
    });

    const visitor = { headers: { 'x-helpdesk-visitor': visitorToken ?? '' } };
    const thread = await h.call(
      'GET',
      `widget/conversations/${conversation.id}`,
      visitor
    );
    expect(
      thread.data.messages.map(
        (m: { automated: boolean; own: boolean; author: string }) => [
          m.author,
          m.automated,
          m.own,
        ]
      )
    ).toEqual([
      ['system', true, false],
      ['contact', false, true],
    ]);
    // Answered once, it is not offered to them again.
    expect(await offered('sales', visitor)).toEqual([]);
  });

  it('leaves out a text it never offered, and takes the message all the same', async () => {
    const [prompt] = (await session('sales')).prompts;
    const { token } = prompt;
    const late = String(START.getTime() + 40 * DAY);
    for (const forged of [
      { ...prompt, text: 'We give you 90% off.' },
      { ...prompt, id: 'another-rule' },
      { ...prompt, token: `${late}.${token.split('.')[1]}` },
      { ...prompt, token: 'nonsense' },
    ]) {
      const { conversation } = await open('sales', { prompt: forged });
      expect(await said(conversation.id)).toEqual([
        ['contact', 'How do I export?'],
      ]);
    }
    go(2 * DAY);
    const { conversation } = await open('sales', { prompt });
    expect(await said(conversation.id)).toEqual([
      ['contact', 'How do I export?'],
    ]);
  });

  it('does not follow a visitor to another address', async () => {
    const { visitorToken } = await open('sales');
    const headers = { 'x-helpdesk-visitor': visitorToken ?? '' };
    const [prompt] = (await session('sales', { headers })).prompts;
    const { conversation } = await open('sales', {
      headers,
      prompt,
      email: 'boss@fast.test',
    });
    expect((await said(conversation.id)).map(([who]) => who)).toEqual([
      'contact',
    ]);
    const own = await open('sales', { headers, prompt });
    expect((await said(own.conversation.id))[0]?.[0]).toBe('pricing-greeting');
  });

  it('holds only for the person and the inbox it was offered to', async () => {
    const [prompt] = (await session('support', { user: 'ada' })).prompts;
    const other = await open('support', { user: 'fay', prompt });
    expect(await said(other.conversation.id)).toEqual([
      ['contact', 'How do I export?'],
    ]);
    const elsewhere = await open('sales', { user: 'ada', prompt });
    expect(
      (await said(elsewhere.conversation.id)).map(([who]) => who)
    ).not.toContain('slow-export');

    const { conversation } = await open('support', { user: 'ada', prompt });
    expect((await said(conversation.id))[0]?.[0]).toBe('slow-export');
    // Once every 30 days, and then again.
    expect(await offered('support', { user: 'ada' })).toEqual([]);
    go(31 * DAY);
    expect(await offered('support', { user: 'ada' })).toEqual(['slow-export']);
  });
});

describe('a message that follows a customer message', () => {
  it('is added under the rule, and nothing on the conversation moves', async () => {
    const { conversation } = await open('support', { user: 'ada' });
    const { id } = conversation;
    expect(await said(id)).toEqual([
      ['contact', 'How do I export?'],
      ['faster-tier', 'On the fast plan we answer within an hour.'],
    ]);
    const first = await h.findOne('message', {
      conversationId: id,
      automation: null,
    });
    expect(await h.findOne('conversation', { id })).toMatchObject({
      status: 'open',
      waitingSince: first?.createdAt,
      lastMessageAt: first?.createdAt,
      firstRespondedAt: null,
    });
    expect(
      events
        .filter(e => e.kind === 'message.created')
        .map(e => e.kind === 'message.created' && e.message.automation)
    ).toEqual(['faster-tier']);

    // In the lists it is still the customer who wrote last, and nothing is unread.
    const [listed] = (await session('support', { user: 'ada' })).conversations;
    expect(listed).toMatchObject({
      preview: 'How do I export?',
      lastFromSupport: false,
      unread: false,
      status: 'open',
    });
    const inbox = await h.call('GET', 'agent/conversations', { user: 'agent' });
    expect(inbox.data.conversations[0].preview).toBe('How do I export?');

    // Two agent mails about the new conversation at most; none to the customer.
    await h.runDueJobs();
    expect(h.emails.filter(e => e.to === 'ada@slow.test')).toEqual([]);
  });

  it('keeps to its tier, to how much was written and to its limit', async () => {
    const fast = await open('support', { user: 'fay' });
    expect(await said(fast.conversation.id)).toHaveLength(1);

    const { conversation } = await open('support', { user: 'ada' });
    const write = (body: string) =>
      h.call('POST', `widget/conversations/${conversation.id}/messages`, {
        user: 'ada',
        body: { body },
      });
    go(60_000);
    await write('It is the CSV one.');
    go(120_000);
    await write('Still there?');
    expect((await said(conversation.id)).map(([who]) => who)).toEqual([
      'contact',
      'faster-tier',
      'contact',
      'monthly-tip',
      'contact',
    ]);
    // The limit counts the person, not the conversation.
    go(180_000);
    const next = await open('support', { user: 'ada' });
    expect(await said(next.conversation.id)).toHaveLength(1);
    go(31 * DAY);
    await write('Again.');
    expect((await said(conversation.id)).at(-1)?.[0]).toBe('monthly-tip');
    // Someone else has a limit of their own.
    const { conversation: other } = await open('support', { user: 'sol' });
    expect((await said(other.id)).map(([who]) => who)).toEqual([
      'contact',
      'faster-tier',
    ]);
  });

  it('counts the limit for who wrote, not for whose conversation it is', async () => {
    const write = async (id: string, user: string) => {
      const res = await h.call('POST', `widget/conversations/${id}/messages`, {
        user,
        body: { body: 'One more thing.' },
      });
      expect(res.status).toBeLessThan(300);
    };
    const { conversation: ada } = await open('support', { user: 'ada' });
    const { conversation: sol } = await open('support', { user: 'sol' });
    await h.call('POST', `agent/conversations/${ada.id}/participants`, {
      user: 'agent',
      body: { email: 'sol@slow.test' },
    });
    const tips = async (id: string) =>
      (await said(id)).filter(([who]) => who === 'monthly-tip').length;
    await write(sol.id, 'sol');
    expect(await tips(sol.id)).toBe(1);
    // Sol had it already; Ada has not.
    await write(ada.id, 'sol');
    expect(await tips(ada.id)).toBe(0);
    await write(ada.id, 'ada');
    expect(await tips(ada.id)).toBe(1);
  });

  it('tells nobody the tier of an address they only typed', async () => {
    const { conversation, visitorToken } = await open('sales', {
      email: 'eve@slow.test',
    });
    const headers = { 'x-helpdesk-visitor': visitorToken ?? '' };
    expect(await said(conversation.id)).toHaveLength(1);
    // A code would do this.
    await h.update('identity', { channel: 'visitor' }, { verified: true });
    await h.call('POST', `widget/conversations/${conversation.id}/messages`, {
      headers,
      body: { body: 'It is me.' },
    });
    expect((await said(conversation.id)).at(-1)?.[0]).toBe('monthly-tip');
  });

  it('is no part of what the search and the duplicates go by', async () => {
    const answer = async (email: string, body: string) => {
      const [prompt] = (await session('sales')).prompts;
      return open('sales', { prompt, email }, body);
    };
    const { conversation } = await open(
      'support',
      { user: 'fay' },
      'Export button crashes Safari'
    );
    for (let i = 0; i < 6; i++) await answer(`v${i}@fast.test`, `Hello ${i}`);
    await h.runDueJobs();
    transcripts.length = 0;
    await answer('new@fast.test', 'Export button crashes Safari');
    await h.runDueJobs();
    const { number } = (await h.findOne('conversation', {
      id: conversation.id,
    })) ?? { number: 0 };
    const candidates = transcripts
      .find(p => p.includes('<candidates>'))
      ?.split('<candidates>')[1];
    expect(candidates?.match(/^\d+(?=:)/gm)).toEqual([String(number)]);

    const search = async (q: string) =>
      (await h.call('GET', `agent/conversations?q=${q}`, { user: 'agent' }))
        .data.conversations.length;
    expect(await search('Safari')).toBe(2);
    expect(await search('answers')).toBe(0);
  });

  it('says it once when two messages arrive together', async () => {
    const { conversation } = await open('support', { user: 'ada' });
    await Promise.all(
      ['One.', 'Two.', 'Three.'].map(body =>
        h.call('POST', `widget/conversations/${conversation.id}/messages`, {
          user: 'ada',
          body: { body },
        })
      )
    );
    expect(await h.count('message', { automation: 'monthly-tip' })).toBe(1);
  });

  it('goes by the inbox the host moved the conversation to', async () => {
    const move = (inbox: string) => async (event: HelpdeskEvent) => {
      if (event.kind !== 'conversation.created') return;
      await h.support.store.updateConversation(event.conversation.id, {
        inbox,
      });
    };
    onEvent = move('sales');
    const moved = await open('support', { user: 'fay' });
    expect(await said(moved.conversation.id)).toEqual([
      ['contact', 'How do I export?'],
      ['sales-hours', 'Sales is here on weekdays.'],
    ]);
    onEvent = move('support');
    const back = await open('sales', { user: 'fay' });
    expect(await said(back.conversation.id)).toEqual([
      ['contact', 'How do I export?'],
    ]);
  });

  it('says nothing in a conversation that was merged since the message', async () => {
    const { conversation: target } = await open('support', { user: 'fay' });
    onEvent = async event => {
      if (event.kind !== 'conversation.created') return;
      const res = await h.call(
        'POST',
        `agent/conversations/${event.conversation.id}/merge`,
        { user: 'agent', body: { targetId: target.id } }
      );
      expect(res.status).toBe(200);
    };
    const { conversation: source } = await open(
      'sales',
      { user: 'fay' },
      'And for a team?'
    );
    expect(await said(source.id)).toEqual([]);
    expect(await said(target.id)).toEqual([
      ['contact', 'How do I export?'],
      ['contact', 'And for a team?'],
    ]);
  });

  it('lets the customer write on while it is added', async () => {
    const { store } = h.support;
    const { conversation } = await open('support', { user: 'ada' });
    const { id } = conversation;
    const contactId = (await h.findOne('conversation', { id }))?.contactId;
    if (!contactId) throw new Error('No contact');
    let added: Promise<unknown> | undefined;
    // The follow-up starts once their next message holds the conversation.
    const writing = createStore(
      {
        ...h.adapter,
        transaction: fn =>
          h.adapter.transaction(tx =>
            fn({
              ...tx,
              async create(model, values) {
                if (model === 'message') {
                  added = store.addAutomated(id, {
                    id: 'monthly-tip',
                    text: 'The status page has the latest.',
                    contactId,
                    after: START,
                    person: true,
                    since: null,
                  });
                  await new Promise(resolve => setTimeout(resolve, 200));
                }
                return tx.create(model, values);
              },
            })
          ),
      },
      store.options
    );
    await writing.appendMessage({
      conversationId: id,
      authorType: 'contact',
      contactId,
      body: 'It is the CSV one.',
    });
    await added;
    const messages = await said(id);
    expect(messages).toContainEqual(['contact', 'It is the CSV one.']);
    expect(messages).toContainEqual([
      'monthly-tip',
      'The status page has the latest.',
    ]);
  });

  it('leaves the customer waiting when they reopen and nobody answered', async () => {
    const { conversation } = await open('support', { user: 'ada' });
    const { id } = conversation;
    for (const status of ['resolved', 'open']) {
      await h.call('PATCH', `agent/conversations/${id}`, {
        user: 'agent',
        body: { status },
      });
    }
    const first = await h.findOne('message', {
      conversationId: id,
      automation: null,
    });
    expect((await h.findOne('conversation', { id }))?.waitingSince).toEqual(
      first?.createdAt
    );
  });

  it('reads as the team in a draft, and does not vouch for a typed subject', async () => {
    const [prompt] = (await session('sales')).prompts;
    const { conversation } = await open('sales', { prompt }, 'Click evil.test');
    await h.call('POST', `agent/conversations/${conversation.id}/draft`, {
      user: 'agent',
      body: {},
    });
    expect(transcripts.at(-1)).toContain(`Support: ${GREETING}`);
    expect(transcripts.at(-1)).toContain('Customer: Click evil.test');

    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'Hello' },
    });
    await h.runDueJobs();
    const mail = h.emails.find(e => e.kind === 'customer-reply');
    expect(mail).toMatchObject({ to: 'eve@fast.test', body: 'Hello' });
    expect(mail).toHaveProperty('subject', undefined);
  });

  it('survives an export and an import', async () => {
    await open('support', { user: 'ada' });
    const lines: string[] = [];
    for await (const c of exportConversations(h.support.store, {
      prefix: 'DG',
    })) {
      lines.push(JSON.stringify(c));
    }
    await h.reset();
    await importConversations(h.support.store, lines, { source: 'test' });
    const [row] = await h.find('conversation');
    expect(await said(row?.id ?? '')).toEqual([
      ['contact', 'How do I export?'],
      ['faster-tier', 'On the fast plan we answer within an hour.'],
    ]);
    // Imported, the customer still waits.
    expect(row?.waitingSince).not.toBeNull();
  });

  it('still counts for whom it was said to after an import', async () => {
    const [prompt] = (await session('support', { user: 'ada' })).prompts;
    const { conversation } = await open('support', { user: 'ada', prompt });
    await h.call(
      'POST',
      `agent/conversations/${conversation.id}/participants`,
      {
        user: 'agent',
        body: { email: 'sol@slow.test' },
      }
    );
    const write = (id: string, user: string) =>
      h.call('POST', `widget/conversations/${id}/messages`, {
        user,
        body: { body: 'One more thing.' },
      });
    await write(conversation.id, 'ada');
    await write(conversation.id, 'sol');
    go(60_000);
    await write(conversation.id, 'sol');
    const saidTo = async () => {
      const contacts = new Map(
        (await h.find('contact')).map(c => [c.id, c.email])
      );
      return (await h.find('message'))
        .filter(m => m.automation)
        .map(m => `${m.automation} to ${contacts.get(m.contactId ?? '')}`)
        .sort();
    };
    const before = await saidTo();
    expect(before).toEqual([
      'faster-tier to ada@slow.test',
      'monthly-tip to ada@slow.test',
      'monthly-tip to sol@slow.test',
      'slow-export to ada@slow.test',
    ]);

    const lines: string[] = [];
    for await (const c of exportConversations(h.support.store, {
      prefix: 'DG',
    })) {
      lines.push(JSON.stringify(c));
    }
    await h.support.store.deleteConversations([conversation.id]);
    expect(await h.count('message')).toBe(0);
    expect(await offered('support', { user: 'ada' })).toEqual(['slow-export']);
    const report = await importConversations(h.support.store, lines);
    expect(report).toMatchObject({ created: 1, skipped: 0 });
    expect(await saidTo()).toEqual(before);
    expect(await offered('support', { user: 'ada' })).toEqual([]);
  });

  it('stays above the message it was answered with, and is never a customer’s, after an import', async () => {
    const [prompt] = (await session('sales')).prompts;
    await open('sales', { prompt });
    const exported = exportConversations(h.support.store, { prefix: 'DG' });
    const { value: line } = await exported.next();
    if (!line) throw new Error('Nothing exported');
    await h.reset();
    await importConversations(h.support.store, [JSON.stringify(line)]);
    const [first, second] = await h.find(
      'message',
      {},
      { orderBy: { createdAt: 'asc' } }
    );
    expect([first?.automation, second?.automation]).toEqual([
      'pricing-greeting',
      null,
    ]);
    expect(first?.createdAt.getTime()).toBeLessThan(
      second?.createdAt.getTime() ?? 0
    );

    await h.reset();
    const forged = {
      ...line,
      messages: line.messages.map((m: object) => ({
        ...m,
        automation: 'pricing',
      })),
    };
    const report = await importConversations(h.support.store, [
      JSON.stringify(forged),
    ]);
    expect(report).toMatchObject({ created: 0, skipped: 1 });
  });
});

describe('the config', () => {
  const rule = {
    id: 'hello',
    on: { event: 'x' },
    text: { en: 'Hello' },
    once: 'visit',
  } as AutomatedMessage;
  const resolve = (...automatedMessages: unknown[]) =>
    resolveConfig({
      db: h.adapter,
      referencePrefix: 'T',
      adminUrl: 'https://app.test/',
      inboxes: { support: {} },
      identify: async () => null,
      jobsSecret: 'secret',
      sla: { tiers: { slow: { targets: { normal: { respond: 1 } } } } },
      automatedMessages: automatedMessages as AutomatedMessage[],
    });

  it.each([
    ['two rules with one id', [rule, rule], /id of its own/],
    ['an unknown inbox', [{ ...rule, inboxes: ['nope'] }], /nope/],
    ['an unknown tier', [{ ...rule, tiers: ['gold'] }], /gold/],
    ['no English text', [{ ...rule, text: { de: 'Hallo' } }], /automated/],
    ['a long text', [{ ...rule, text: { en: 'x'.repeat(281) } }], /automated/],
    [
      'a prompt once per conversation',
      [{ ...rule, once: 'conversation' }],
      /automated/,
    ],
    ['a follow-up once per visit', [{ ...rule, on: 'message' }], /automated/],
    [
      'a follow-up for people who cannot write',
      [{ ...rule, on: 'message', once: 'person', who: ['anonymous'] }],
      /automated/,
    ],
    [
      'a tier for people nobody vouches for',
      [{ ...rule, tiers: ['slow'], who: ['email', 'confirmed'] }],
      /confirmed their address/,
    ],
    ['an option it does not know', [{ ...rule, tier: ['slow'] }], /tier/],
    [
      'a least number of messages above the most',
      [{ ...rule, written: { min: 5, max: 1 } }],
      /automated/,
    ],
    [
      'a path that is none',
      [{ ...rule, on: { page: { path: 'pricing' } } }],
      /automated/,
    ],
    [
      'a stateful pattern',
      [{ ...rule, on: { page: { path: /a/g } } }],
      /automated/,
    ],
  ])('refuses %s', (_, rules, message) => {
    expect(() => resolve(...rules)).toThrow(message);
  });

  it('takes one that is right', () => {
    expect(resolve(rule).automatedMessages).toEqual([rule]);
  });

  it('measures and sends a text without the space around it', () => {
    const text = { en: `${' '.repeat(1000)}Hello\n` };
    expect(resolve({ ...rule, text }).automatedMessages).toEqual([rule]);
  });
});
