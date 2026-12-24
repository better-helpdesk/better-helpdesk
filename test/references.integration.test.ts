import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { exportConversations } from '../src';
import { createHarness } from './harness';

// One install whose host sets, changes and removes `referenceFormat`.
const numbered = createHarness();
const formatted = (referenceFormat: string) =>
  createHarness({ db: numbered.adapter, referenceFormat });
const long = formatted('###X-###X');
const spaced = formatted('X-#-#-X');
const digits = formatted('####');
const tiny = formatted('#');
const all = [numbered, long, spaced, digits, tiny];
type Harness = typeof numbered;

beforeEach(async () => {
  await numbered.reset();
  for (const h of all) {
    h.addUser('carol', { email: 'carol@example.test' });
    h.addUser('agent', { isAgent: true });
  }
});
afterAll(async () => {
  for (const h of all) await h.close();
});

async function open(h: Harness) {
  const res = await h.call('POST', 'widget/conversations', {
    user: 'carol',
    body: { inbox: 'support', type: 'question', body: 'Hello' },
  });
  return res.data.conversation as { id: string; reference: string };
}

/** Straight into the store, past the limit on what one customer may open. */
async function openMany(h: Harness, count: number) {
  const contact = await h.support.store.createContact({ name: 'Ada' });
  const opened = await Promise.all(
    Array.from({ length: count }, () =>
      h.support.store.createConversation(
        { inbox: 'support', type: 'question', contactId: contact.id },
        { body: 'Hello', contactId: contact.id, verified: true }
      )
    )
  );
  return opened.map(o => h.support.reference(o.conversation));
}

async function search(h: Harness, q: string) {
  const res = await h.call(
    'GET',
    `agent/conversations?q=${encodeURIComponent(q)}`,
    { user: 'agent' }
  );
  return res.data.conversations.map((c: { id: string }) => c.id);
}

const messages = (conversationId: string) =>
  numbered.count('message', { conversationId });

function reply(h: Harness, reference: string, from = 'carol@example.test') {
  return h.support.handleInbound({
    messageId: `<${randomUUID()}@mail.test>`,
    from: { address: from },
    to: [`support+${reference}@devguard.test`],
    subject: 'Re',
    text: 'By email',
    references: [],
    verified: true,
    automated: false,
    attachments: [],
  });
}

describe('referenceFormat', () => {
  it.each([
    [long, /^DG-\d{3}[A-HJ-NP-Z]-\d{3}[A-HJ-NP-Z]$/],
    [spaced, /^DG-[A-HJ-NP-Z]-\d-\d-[A-HJ-NP-Z]$/],
    [digits, /^DG-\d{4}$/],
  ])(
    'gives a new conversation a reference that search and email replies find: %#',
    async (h, pattern) => {
      const { id, reference } = await open(h);
      expect(reference).toMatch(pattern);
      expect(await search(h, reference)).toEqual([id]);
      expect(await search(h, reference.toLowerCase())).toEqual([id]);
      await reply(h, reference.toLowerCase());
      expect(await messages(id)).toBe(2);
      expect(await numbered.count('conversation')).toBe(1);
    }
  );

  it('keeps a stranger who has a reference out of its conversation', async () => {
    const { id, reference } = await open(long);
    await reply(long, reference, 'mallory@evil.test');
    expect(await messages(id)).toBe(1);
    expect(await numbered.count('conversation')).toBe(2);
  });

  it('never shows or answers to the number behind a code', async () => {
    const { id, reference } = await open(long);
    const number = (await numbered.findOne('conversation', { id }))?.number;
    const seen = await long.call('GET', `widget/conversations/${id}`, {
      user: 'carol',
    });
    expect(seen.data.conversation).toMatchObject({ id, reference });
    expect(seen.data.conversation).not.toHaveProperty('number');
    expect(await search(long, `DG-${number}`)).toEqual([]);
    await reply(long, `DG-${number}`);
    expect(await messages(id)).toBe(1);
  });

  it('is the reference everywhere the team reads one', async () => {
    const { id, reference } = await open(long);
    await long.call('PATCH', `agent/conversations/${id}`, {
      user: 'agent',
      body: { status: 'resolved' },
    });
    const get = async (path: string) =>
      (await long.call('GET', `agent/${path}`, { user: 'agent' })).data;

    expect((await get(`conversations/${id}`)).conversation.reference).toBe(
      reference
    );
    const { entries } = await get('audit');
    expect(
      entries.find((e: { target: string }) => e.target === id)
    ).toMatchObject({ targetReference: reference });

    const chat = await long.call('POST', 'widget/conversations', {
      user: 'carol',
      body: { inbox: 'support', type: 'question', kind: 'chat', body: 'Hi' },
    });
    const { notifications } = await get('notifications');
    expect(notifications).toContainEqual(
      expect.objectContaining({
        kind: 'chat',
        reference: chat.data.conversation.reference,
      })
    );

    const exported: string[] = [];
    for await (const c of exportConversations(long.support.store, {
      prefix: 'DG',
    })) {
      exported.push(c.reference);
    }
    expect(exported).toContain(reference);
  });
});

describe('changing referenceFormat', () => {
  it('leaves every earlier conversation its reference, and finds them all', async () => {
    const opened = [
      await open(numbered),
      await open(long),
      await open(spaced),
      await open(numbered),
    ];
    for (const h of [numbered, long, spaced]) {
      for (const { id, reference } of opened) {
        const seen = await h.call('GET', `widget/conversations/${id}`, {
          user: 'carol',
        });
        expect(seen.data.conversation.reference).toBe(reference);
        expect(await search(h, reference)).toEqual([id]);
      }
    }
    for (const { id, reference } of opened) {
      await reply(spaced, reference);
      expect(await messages(id)).toBe(2);
    }
  });

  it('gives no number away twice, as a code or as the next number', async () => {
    const first = await open(numbered);
    const next = Number(first.reference.slice('DG-'.length)) + 1;
    // As `####` could have drawn it.
    const code = await open(digits);
    await numbered.update(
      'conversation',
      { id: code.id },
      { code: String(next + 1) }
    );
    const after = await open(numbered);
    expect(after.reference).toBe(`DG-${next + 2}`);
    expect(await search(numbered, `DG-${next + 1}`)).toEqual([code.id]);
  });
});

describe('a format with few references', () => {
  it('gives conversations opened at once one each, and longer ones when it runs out', async () => {
    const references = await openMany(tiny, 25);
    expect(new Set(references).size).toBe(25);
    for (const reference of references) expect(reference).toMatch(/^DG-\d+$/);
    expect(references.some(r => r.length > 'DG-0'.length)).toBe(true);
  });
});
