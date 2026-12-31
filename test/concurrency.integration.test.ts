import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createStore } from '../src/db/store';
import { createHarness } from './harness';

const h = createHarness();
beforeEach(() => h.reset());
afterAll(() => h.close());

// What the database gives each adapter differently: these hold on all of them.
describe('concurrency', () => {
  it('claims each of 50 jobs exactly once across 5 runners', async () => {
    for (let i = 0; i < 50; i++) {
      await h.support.store.enqueueJob('ai-triage', {
        conversationId: randomUUID(),
      });
    }
    const runs = await Promise.all(
      Array.from({ length: 5 }, () => h.support.store.claimJobs(10))
    );
    const ids = runs.flat().map(j => j.id);
    expect(ids).toHaveLength(50);
    expect(new Set(ids).size).toBe(50);
  });

  it('counts 50 simultaneous hits on one rate limit as 50', async () => {
    const totals = await Promise.all(
      Array.from({ length: 50 }, () => h.support.store.hitRateLimit('ip:1'))
    );
    expect(Math.max(...totals)).toBe(50);
    const [row] = await h.find('rate_limit', { key: 'ip:1' });
    expect(row?.count).toBe(50);
  });

  it('hands out distinct references to conversations opened at once', async () => {
    const contact = await h.support.store.createContact({ name: 'Ada' });
    const opened = await Promise.all(
      Array.from({ length: 20 }, () =>
        h.support.store.createConversation(
          { inbox: 'support', type: 'question', contactId: contact.id },
          { body: 'Hello', contactId: contact.id, verified: true }
        )
      )
    );
    const numbers = opened.map(o => o.conversation.number);
    expect(new Set(numbers).size).toBe(20);
  });
});

describe('tags', () => {
  it('keeps the tags of one writer whole when two write at once', async () => {
    const contact = await h.support.store.createContact({ name: 'Ada' });
    const { conversation } = await h.support.store.createConversation(
      { inbox: 'support', type: 'question', contactId: contact.id },
      { body: 'Hello', contactId: contact.id, verified: true }
    );
    for (let round = 0; round < 10; round++) {
      const writes = await Promise.allSettled([
        h.support.store.updateConversation(conversation.id, {
          tags: ['a', 'b'],
        }),
        h.support.store.updateConversation(conversation.id, {
          tags: ['a', 'c'],
        }),
      ]);
      expect(writes.map(w => w.status)).toEqual(['fulfilled', 'fulfilled']);
      const tags = (await h.support.store.getConversation(conversation.id))
        ?.tags;
      expect([
        ['a', 'b'],
        ['a', 'c'],
      ]).toContainEqual(tags);
    }
  });
});

/** A store that has `start` begin while it writes a message and holds the conversation. */
function storeWriting(start: () => Promise<unknown>) {
  return createStore(
    {
      ...h.adapter,
      transaction: fn =>
        h.adapter.transaction(tx =>
          fn({
            ...tx,
            async create(model, values) {
              if (model === 'message') {
                start().catch(() => {});
                await new Promise(resolve => setTimeout(resolve, 200));
              }
              return tx.create(model, values);
            },
          })
        ),
    },
    h.support.store.options
  );
}

describe('a contact that is merged while something is written to a conversation', () => {
  const EMAIL = 'ada@example.test';
  const { store } = h.support;
  const email = { channel: 'email', externalId: EMAIL } as const;

  /** Ada, who proved her address, joins the account that claims it. */
  async function claimed() {
    const ada = await store.createContact(
      { name: 'Ada', email: EMAIL },
      { ...email, verified: true }
    );
    const account = await store.createContact(
      { name: 'Ada L.', email: EMAIL },
      { channel: 'host', externalId: 'ada', verified: true }
    );
    return {
      ada: ada.id,
      into: account.id,
      merge: () => store.claimAddress(account.id, EMAIL),
    };
  }

  /** Ada, who typed her address, joins the contact that proved it before. */
  async function confirmed() {
    const before = await store.createContact(
      { name: 'Ada L.', email: EMAIL },
      { ...email, verified: true }
    );
    const ada = await store.createContact(
      { name: 'Ada', email: EMAIL },
      { channel: 'visitor', externalId: 'token', verified: false }
    );
    return {
      ada: ada.id,
      into: before.id,
      merge: () => store.confirmVisitor(ada.id, 'token', EMAIL),
    };
  }

  async function byAgent() {
    const ada = await store.createContact({ name: 'Ada' });
    const other = await store.createContact({ name: 'Ada L.' });
    return {
      ada: ada.id,
      into: other.id,
      merge: () => store.mergeContacts(other.id, ada.id),
    };
  }

  const reply = (conversationId: string, contactId: string) => ({
    conversationId,
    authorType: 'contact' as const,
    contactId,
    body: 'One more thing',
  });
  const tip = (contactId: string) => ({
    id: 'tip',
    text: 'One more thing',
    contactId,
    after: new Date(),
    person: true,
    since: null,
  });

  it.each([
    ['an agent merges them', 'opener', byAgent],
    ['an agent merges them', 'participant', byAgent],
    ['an account claims their address', 'opener', claimed],
    ['an account claims their address', 'participant', claimed],
    ['they confirm their address', 'opener', confirmed],
    ['they confirm their address', 'participant', confirmed],
  ] as const)(
    'keeps both when %s and they are its %s',
    async (_, role, setUp) => {
      for (const kind of ['message', 'automated message'] as const) {
        await h.reset();
        const { ada, into, merge } = await setUp();
        const opener =
          role === 'opener'
            ? ada
            : (await store.createContact({ name: 'Grace' })).id;
        const { conversation } = await store.createConversation(
          { inbox: 'support', type: 'question', contactId: opener },
          { body: 'Hello', contactId: opener, verified: true }
        );
        if (role === 'participant') {
          await store.addParticipant(conversation.id, ada);
        }

        let merged: Promise<unknown> | undefined;
        const writing = storeWriting(() => {
          merged = merge();
          return merged;
        });
        const written =
          kind === 'message'
            ? await writing.appendMessage(reply(conversation.id, ada))
            : await writing.addAutomated(conversation.id, tip(ada));
        await merged;

        expect(await h.findOne('contact', { id: ada })).toBeNull();
        expect(
          (await h.findOne('message', { id: written?.id ?? '' }))?.contactId
        ).toBe(into);
        const people = await store.listPeople(
          await store.getConversation(conversation.id).then(c => {
            if (!c) throw new Error('No conversation');
            return c;
          })
        );
        expect(people.map(p => p.contact.id)).toEqual(
          role === 'opener' ? [into] : [opener, into]
        );
      }
    }
  );

  it('never loses a conversation they open during the merge', async () => {
    const { ada, into } = await byAgent();
    let opening: Promise<string | null> | undefined;
    const merging = createStore(
      {
        ...h.adapter,
        transaction: fn =>
          h.adapter.transaction(tx =>
            fn({
              ...tx,
              async updateMany(model, where, patch) {
                const count = await tx.updateMany(model, where, patch);
                // Everything has moved, and the contact is about to go.
                if (model === 'identity' && !opening) {
                  opening = store
                    .createConversation(
                      { inbox: 'support', type: 'question', contactId: ada },
                      { body: 'Hello', contactId: ada, verified: true }
                    )
                    .then(
                      ({ conversation }) => conversation.id,
                      () => null
                    );
                  await new Promise(resolve => setTimeout(resolve, 200));
                }
                return count;
              },
            })
          ),
      },
      store.options
    );
    const merged = await merging.mergeContacts(into, ada).then(
      () => true,
      () => false
    );
    expect(opening).toBeDefined();
    const opened = await opening;
    // Which of the two is refused, if any, is up to the database.
    expect(merged || Boolean(opened)).toBe(true);
    expect((await h.find('conversation')).map(c => c.id)).toEqual(
      opened ? [opened] : []
    );
    expect((await h.findOne('contact', { id: ada })) === null).toBe(merged);
  });
});

describe('an agent who is removed while their reply is written', () => {
  it('has sent it, and their conversations go back to the team', async () => {
    const { store } = h.support;
    const contact = await store.createContact({ name: 'Ada' });
    const agent = await h.insert('agent', {
      externalUserId: 'grace',
      name: 'Grace',
    });
    const open = async () => {
      const { conversation } = await store.createConversation(
        {
          inbox: 'support',
          type: 'question',
          contactId: contact.id,
          assigneeId: agent.id,
        },
        { body: 'Hello', contactId: contact.id, verified: true }
      );
      return conversation.id;
    };
    const [answered, other] = [await open(), await open()];

    let removed: Promise<unknown> | undefined;
    const writing = storeWriting(() => {
      removed = h.support.removeAgent('grace');
      return removed;
    });
    const reply = await writing.appendMessage({
      conversationId: answered,
      authorType: 'agent',
      agentId: agent.id,
      body: 'Hello Ada',
    });
    await removed;

    expect(await h.findOne('message', { id: reply?.id ?? '' })).toMatchObject({
      agentId: agent.id,
      body: 'Hello Ada',
    });
    expect(
      (await h.findOne('agent', { id: agent.id }))?.deactivatedAt
    ).toBeInstanceOf(Date);
    const conversations = await h.find('conversation');
    expect(conversations.map(c => c.assigneeId)).toEqual([null, null]);
    const events = await h.find('conversation_event', { kind: 'assigneeId' });
    expect(events.map(e => e.conversationId).sort()).toEqual(
      [answered, other].sort()
    );
    expect(events.map(e => e.data)).toEqual([
      { from: agent.id, to: null },
      { from: agent.id, to: null },
    ]);
  });
});
