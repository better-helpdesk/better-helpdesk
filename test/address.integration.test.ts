import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { type InboundMessage, importConversations } from '../src';
import { createStore } from '../src/db/store';
import { importContacts } from '../src/import';
import { createHarness } from './harness';

const h = createHarness();
const JANE = 'jane@bank.test';

beforeEach(async () => {
  await h.reset();
  h.addUser('agent', { isAgent: true });
});
afterAll(() => h.close());

const mail = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
  messageId: `<${Math.random()}@bank.test>`,
  from: { address: JANE, name: 'Jane' },
  to: ['support@devguard.test'],
  subject: 'Hello',
  text: 'text',
  references: [],
  verified: true,
  automated: false,
  attachments: [],
  ...overrides,
});

async function openTo(recipient: { email: string } | { contactId?: string }) {
  const res = await h.call('POST', 'agent/conversations', {
    user: 'agent',
    body: {
      inbox: 'support',
      type: 'question',
      subject: 'Your contract',
      body: 'As agreed on the phone',
      ...recipient,
    },
  });
  expect(res.status).toBe(201);
  return res.data.conversation as { id: string; reference: string };
}

/** Someone who typed Jane's address into the public form. */
async function visitor() {
  const res = await h.call('POST', 'widget/conversations', {
    body: { inbox: 'sales', type: 'lead', body: 'hi', email: JANE },
  });
  expect(res.status).toBe(201);
  return { headers: { 'x-helpdesk-visitor': res.data.visitorToken as string } };
}

/** A user of the host with Jane's address, which the host never verified, and no message yet. */
async function account() {
  h.addUser('eve', { email: JANE, emailVerified: false });
  const refused = await h.call('POST', 'widget/conversations', {
    user: 'eve',
    body: { inbox: 'support', type: 'question', body: 'x', orgId: 'org-x' },
  });
  expect(refused.status).toBe(403);
  return { user: 'eve' };
}

const reads = async (
  who: { headers: Record<string, string> } | { user: string },
  id: string
) => (await h.call('GET', `widget/conversations/${id}`, who)).status;

const lists = async (
  who: { headers: Record<string, string> } | { user: string }
) =>
  (
    await h.call('GET', 'widget/session?inbox=support', who)
  ).data.conversations.map((c: { subject: string }) => c.subject);

const importOld = () =>
  importConversations(h.support.store, [
    JSON.stringify({
      inbox: 'support',
      type: 'question',
      subject: 'Old ticket',
      status: 'resolved',
      createdAt: '2026-01-01T00:00:00Z',
      resolvedAt: '2026-01-02T00:00:00Z',
      contact: { name: 'Jane', email: JANE },
      messages: [
        {
          author: 'contact',
          body: 'my old question',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    }),
  ]);

describe('a conversation filed under an address', () => {
  it('does not go to a visitor who only typed the address', async () => {
    const typed = await visitor();
    const { id } = await openTo({ email: JANE });
    expect(await reads(typed, id)).toBe(404);
    await importOld();
    expect(await lists(typed)).not.toContain('Old ticket');
  });

  it('does not go to an account whose address the host never verified, nor do later emails', async () => {
    const eve = await account();
    const { id, reference } = await openTo({ email: JANE });
    expect(await reads(eve, id)).toBe(404);
    await h.support.handleInbound(
      mail({ to: [`support+${reference}@devguard.test`] })
    );
    await h.support.handleInbound(mail({ subject: 'Confidential' }));
    await importOld();
    expect(await lists(eve)).toEqual([]);
    expect(await h.count('contact', { email: JANE })).toBe(2);
  });

  it('keeps later emails from an account the agent picked by hand', async () => {
    const eve = await account();
    const contact = await h.findOne('contact', { email: JANE });
    const { reference } = await openTo({ contactId: contact?.id });
    await h.support.handleInbound(
      mail({ to: [`support+${reference}@devguard.test`] })
    );
    await h.support.handleInbound(mail({ subject: 'Confidential' }));
    expect(await lists(eve)).toEqual(['Your contract']);
  });

  it('goes to whoever proved the address, however many only typed it', async () => {
    await visitor();
    h.addUser('jane', { email: JANE });
    const jane = { user: 'jane' };
    await h.call('GET', 'widget/session?inbox=support', jane);
    await h.call('POST', 'widget/conversations', {
      ...jane,
      body: { inbox: 'support', type: 'question', body: 'Mine' },
    });
    const { id } = await openTo({ email: JANE });
    expect(await reads(jane, id)).toBe(200);
  });

  it('goes to an account from the moment the host verifies its address', async () => {
    h.addUser('jane', { email: JANE, emailVerified: false });
    const jane = { user: 'jane' };
    const write = (body: string) =>
      h.call('POST', 'widget/conversations', {
        ...jane,
        body: { inbox: 'support', type: 'question', body, subject: body },
      });
    await write('Before');
    h.addUser('jane', { email: JANE });
    await write('After');

    await openTo({ email: JANE });
    await importOld();
    await h.support.handleInbound(mail({ subject: 'By email' }));

    expect((await lists(jane)).sort()).toEqual([
      'After',
      'Before',
      'By email',
      'Old ticket',
      'Your contract',
    ]);
    expect(await h.count('contact', { email: JANE })).toBe(1);
  });

  it('follows an account that is verified after the person wrote by email', async () => {
    const eve = await account();
    await h.support.handleInbound(mail({ subject: 'By email' }));
    expect(await lists(eve)).toEqual([]);

    h.addUser('eve', { email: JANE });
    expect(await lists(eve)).toEqual(['By email']);
    expect(await h.count('contact', { email: JANE })).toBe(1);
  });

  it('brings along what the person mailed while their account was unverified', async () => {
    h.addUser('jane', { email: JANE, emailVerified: false });
    const jane = { user: 'jane' };
    await h.call('POST', 'widget/conversations', {
      ...jane,
      body: {
        inbox: 'support',
        type: 'question',
        subject: 'Before',
        body: 'Hello',
      },
    });
    await h.support.handleInbound(mail({ subject: 'By email' }));
    expect(await lists(jane)).toEqual(['Before']);

    h.addUser('jane', { email: JANE });
    expect((await lists(jane)).sort()).toEqual(['Before', 'By email']);
  });

  it('stays with the first of two accounts that claim one address', async () => {
    const eve = await account();
    h.addUser('jane', { email: JANE });
    await h.call('POST', 'widget/conversations', {
      user: 'jane',
      body: { inbox: 'support', type: 'question', subject: 'Mine', body: 'x' },
    });
    h.addUser('eve', { email: JANE });
    expect(await lists(eve)).toEqual([]);
    expect(await lists({ user: 'jane' })).toEqual(['Mine']);
  });

  it('does not follow a verified account to a person who has just moved to another address', async () => {
    const { store } = h.support;
    const email = (externalId: string, verified: boolean) =>
      ({ channel: 'email', externalId, verified }) as const;
    const ann = await store.createContact(
      { name: 'Ann', email: JANE },
      email(JANE, true)
    );
    const late = await store.createContact(
      { name: 'Jane', email: JANE },
      { channel: 'host', externalId: 'jane', verified: true }
    );
    // The address moves between the lookup and the lock.
    const racing = createStore(
      {
        ...h.adapter,
        async transaction(fn) {
          await h.remove('identity', { externalId: JANE });
          await store.addIdentity(ann.id, email('ann@new.test', true));
          return h.adapter.transaction(fn);
        },
      },
      store.options
    );
    expect(await racing.claimAddress(late.id, JANE)).toBe(false);
    expect(await h.count('contact')).toBe(2);
  });

  it('uses one contact for everything addressed to the same person', async () => {
    await openTo({ email: JANE });
    await openTo({ email: JANE });
    await importOld();
    expect(await h.count('contact', { email: JANE })).toBe(1);
  });

  it('does not put imported details on the contact of someone who typed the address', async () => {
    const typed = await visitor();
    await importContacts(h.support.store, [{ email: JANE, name: 'Jane Roe' }], {
      leadStages: [],
    });
    expect(
      (await h.call('GET', 'widget/session?inbox=sales', typed)).data.name
    ).toBeNull();
  });
});

describe('the label on an address', () => {
  const label = async (user: string) => {
    const res = await h.call('POST', 'widget/conversations', {
      user,
      body: { inbox: 'support', type: 'question', body: 'Hello' },
    });
    return (
      await h.call('GET', `agent/conversations/${res.data.conversation.id}`, {
        user: 'agent',
      })
    ).data.contact.verified;
  };

  it('says verified only when the host said so of the address, not of the account', async () => {
    h.addUser('eve', { email: JANE, emailVerified: false });
    h.addUser('ada');
    expect(await label('eve')).toBe(false);
    expect(await label('ada')).toBe(true);
  });
});
