import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';

import type { InboundMessage } from '../src';
import { ago, createHarness, DAY, HOUR, MINUTE } from './harness';

const h = createHarness({
  customFields: {
    contact: [
      {
        key: 'tier',
        label: { en: 'Tier', de: 'Stufe', fr: 'Niveau' },
        type: 'select',
        options: ['gold', 'silver'],
      },
    ],
  },
});
const orgA = { id: 'org-a', name: 'Org A' };
const orgB = { id: 'org-b', name: 'Org B' };

beforeEach(() => h.reset());
afterAll(() => h.close());

async function open(user: string, extra: Record<string, unknown> = {}) {
  const res = await h.call('POST', 'widget/conversations', {
    user,
    body: {
      inbox: 'support',
      type: 'question',
      subject: 'How do I export?',
      body: 'Looking for the export button',
      ...extra,
    },
  });
  expect(res.status).toBe(201);
  return res.data.conversation as { id: string; reference: string };
}

describe('agent access', () => {
  it('refuses callers who are not agents', async () => {
    h.addUser('ada');
    expect((await h.call('GET', 'agent/conversations')).status).toBe(401);
    expect(
      (await h.call('GET', 'agent/conversations', { user: 'ada' })).status
    ).toBe(403);
  });

  it('records an agent on first use and lists the inbox longest-waiting first', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const first = await open('ada');
    await h.update(
      'conversation',
      { id: first.id },
      { waitingSince: ago(3 * HOUR) }
    );
    const second = await open('ada');
    const res = await h.call('GET', 'agent/conversations', { user: 'agent' });
    expect(res.data.conversations.map((c: { id: string }) => c.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(await h.count('agent')).toBe(1);
  });

  it('stops the waiting clock on a public reply, not on a note', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    const waiting = async () => (await h.find('conversation'))[0]?.waitingSince;

    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'note', internal: true },
    });
    expect(await waiting()).not.toBeNull();
    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'reply' },
    });
    expect(await waiting()).toBeNull();
  });

  it('reopens a resolved conversation when the customer writes again', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    await h.call('PATCH', `agent/conversations/${conversation.id}`, {
      user: 'agent',
      body: { status: 'resolved' },
    });
    await h.call('POST', `widget/conversations/${conversation.id}/messages`, {
      user: 'ada',
      body: { body: 'still broken' },
    });
    const [row] = await h.find('conversation');
    expect({ status: row?.status, resolvedAt: row?.resolvedAt }).toEqual({
      status: 'open',
      resolvedAt: null,
    });
  });

  it('assigns an unassigned conversation to the agent who replies, and leaves notes and other assignees alone', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    h.addUser('bea', { isAgent: true });
    await h.call('GET', 'agent/me', { user: 'agent' });
    await h.call('GET', 'agent/me', { user: 'bea' });
    const me = (await h.findOne('agent', { name: 'agent' }))?.id;
    const bea = (await h.findOne('agent', { name: 'bea' }))?.id;
    const assigneeOf = async (id: string) =>
      (await h.findOne('conversation', { id }))?.assigneeId ?? null;

    const first = await open('ada');
    const noted = await h.call(
      'POST',
      `agent/conversations/${first.id}/messages`,
      { user: 'agent', body: { body: 'Looking into it', internal: true } }
    );
    expect(noted.status).toBe(201);
    expect(await assigneeOf(first.id)).toBeNull();
    const replied = await h.call(
      'POST',
      `agent/conversations/${first.id}/messages`,
      { user: 'agent', body: { body: 'The button is under Shipments.' } }
    );
    expect(replied.status).toBe(201);
    expect(await assigneeOf(first.id)).toBe(me);
    const detail = await h.call('GET', `agent/conversations/${first.id}`, {
      user: 'agent',
    });
    expect(detail.data.events.map((e: { kind: string }) => e.kind)).toContain(
      'assigneeId'
    );

    const second = await open('ada');
    await h.call('PATCH', `agent/conversations/${second.id}`, {
      user: 'agent',
      body: { assigneeId: bea },
    });
    await h.call('POST', `agent/conversations/${second.id}/messages`, {
      user: 'agent',
      body: { body: 'Bea has this one, but here is a first answer.' },
    });
    expect(await assigneeOf(second.id)).toBe(bea);

    // Reply to all claims too, unless the same request set the assignee.
    const third = await open('ada');
    const fourth = await open('ada');
    await h.call('POST', 'agent/conversations/bulk', {
      user: 'agent',
      body: { ids: [third.id], reply: 'We are on it.' },
    });
    expect(await assigneeOf(third.id)).toBe(me);
    await h.call('POST', 'agent/conversations/bulk', {
      user: 'agent',
      body: { ids: [fourth.id], assigneeId: null, reply: 'Back to the pool.' },
    });
    expect(await assigneeOf(fourth.id)).toBeNull();

    const fifth = await open('ada');
    await h.support.addNote(fifth.id, 'Fixed in 4.12.1.', {
      agentUserId: 'user-agent',
      internal: false,
    });
    expect(await assigneeOf(fifth.id)).toBe(me);
  });

  it('refuses an unknown assignee', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    const res = await h.call(
      'PATCH',
      `agent/conversations/${conversation.id}`,
      {
        user: 'agent',
        body: { assigneeId: '00000000-0000-4000-8000-000000000000' },
      }
    );
    expect(res.status).toBe(400);
  });
});

describe('jobs and email', () => {
  it('rejects the jobs endpoint without the secret', async () => {
    expect((await h.call('POST', 'jobs')).status).toBe(401);
    expect(
      (
        await h.call('POST', 'jobs', {
          headers: { authorization: 'Bearer nope' },
        })
      ).status
    ).toBe(401);
    expect(
      (
        await h.call('POST', 'jobs', {
          headers: { authorization: 'Bearer jobs-secret' },
        })
      ).status
    ).toBe(200);
  });

  it('claims each job once under concurrent runners', async () => {
    for (let i = 0; i < 20; i++) {
      await h.support.store.enqueueJob('ai-triage', {
        conversationId: randomUUID(),
      });
    }
    const [a, b] = await Promise.all([
      h.support.store.claimJobs(15),
      h.support.store.claimJobs(15),
    ]);
    const ids = [...(a ?? []), ...(b ?? [])].map(j => j.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
  });

  it('backs a failing job off and parks it after its last attempt', async () => {
    await h.support.store.enqueueJob('no-such-kind', {});
    for (let i = 0; i < 5; i++) await h.runDueJobs();
    const [job] = await h.find('job');
    expect(job?.attempts).toBe(5);
    expect(job?.runAt.getTime()).toBeGreaterThanOrEqual(
      Date.parse('9999-01-01')
    );
    expect(job?.lastError).toContain('no-such-kind');
  });

  it('emails agents about a new conversation', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
    await h.call('GET', 'agent/me', { user: 'agent' });
    const conversation = await open('ada');
    await h.runDueJobs();
    expect(h.emails).toEqual([
      expect.objectContaining({
        kind: 'agent-new',
        to: 'agent@devguard.test',
        reference: conversation.reference,
      }),
    ]);
  });

  it('emails the customer a reply they have not seen, with the threading address', async () => {
    h.addUser('ada', { email: 'ada@example.test' });
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
    const conversation = await open('ada');
    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'Here is how' },
    });
    await h.runDueJobs();
    const replies = h.emails.filter(e => e.kind === 'customer-reply');
    expect(replies).toEqual([
      expect.objectContaining({
        to: 'ada@example.test',
        body: 'Here is how',
        replyTo: `support+${conversation.reference}@devguard.test`,
      }),
    ]);
  });

  it('skips the reply email when the customer already saw it in the widget', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'Here is how' },
    });
    await h.call('POST', `widget/conversations/${conversation.id}/seen`, {
      user: 'ada',
      body: {},
    });
    await h.runDueJobs();
    expect(h.emails.filter(e => e.kind === 'customer-reply')).toEqual([]);
  });

  it('emails each agent mentioned in a note, once, and not the author', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
    h.addUser('bea', { isAgent: true, email: 'bea@devguard.test' });
    h.addUser('cy', { isAgent: true, email: 'cy@devguard.test' });
    const ids: Record<string, string> = {};
    for (const user of ['agent', 'bea', 'cy']) {
      ids[user] = (await h.call('GET', 'agent/me', { user })).data.agent.id;
    }
    const conversation = await open('ada');
    const res = await h.call(
      'POST',
      `agent/conversations/${conversation.id}/messages`,
      {
        user: 'agent',
        body: {
          body: '@bea @cy can you look at this?',
          internal: true,
          notify: [ids.bea, ids.cy, ids.bea, ids.agent],
        },
      }
    );
    expect(res.status).toBe(201);
    await h.runDueJobs();
    const mentions = h.emails.filter(e => e.kind === 'agent-mention');
    expect(mentions.map(e => e.to).sort()).toEqual([
      'bea@devguard.test',
      'cy@devguard.test',
    ]);
    expect(mentions[0]).toEqual(
      expect.objectContaining({
        reference: conversation.reference,
        subject: 'How do I export?',
        body: '@bea @cy can you look at this?',
        authorName: 'agent',
        url: expect.stringContaining(conversation.id),
      })
    );
    const detail = await h.call(
      'GET',
      `agent/conversations/${conversation.id}`,
      {
        user: 'agent',
      }
    );
    expect(
      detail.data.events.find((e: { kind: string }) => e.kind === 'mentioned')
        ?.data
    ).toEqual({ agentIds: [ids.bea, ids.cy] });
  });

  it('refuses more than 20 mentions', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    const res = await h.call(
      'POST',
      `agent/conversations/${conversation.id}/messages`,
      {
        user: 'agent',
        body: {
          body: 'Everyone',
          internal: true,
          notify: Array.from({ length: 21 }, () => randomUUID()),
        },
      }
    );
    expect(res.status).toBe(400);
  });

  it('reminds agents once about a customer left waiting, quoting their newest message', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
    await h.call('GET', 'agent/me', { user: 'agent' });
    const { id } = await open('ada');
    const reply = await h.call('POST', `widget/conversations/${id}/messages`, {
      user: 'ada',
      body: { body: 'Still looking, any news?' },
    });
    expect(reply.status).toBe(201);
    await h.update('conversation', {}, { waitingSince: ago(2 * HOUR) });
    await h.runDueJobs();
    await h.runDueJobs();
    expect(h.emails.filter(e => e.kind === 'agent-reminder')).toEqual([
      expect.objectContaining({
        subject: 'How do I export?',
        body: 'Still looking, any news?',
      }),
    ]);
  });

  it('still reminds agents about every waiting customer after a send fails', async () => {
    const sent: string[] = [];
    let failed = false;
    const flaky = createHarness({
      email: {
        async send(message) {
          if (message.kind === 'agent-reminder' && !failed) {
            failed = true;
            throw new Error('mail provider down');
          }
          if (message.kind === 'agent-reminder') sent.push(message.reference);
        },
      },
    });
    try {
      flaky.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
      await flaky.call('GET', 'agent/me', { user: 'agent' });
      for (const user of ['ada', 'bob', 'cleo']) {
        flaky.addUser(user);
        const res = await flaky.call('POST', 'widget/conversations', {
          user,
          body: { inbox: 'support', type: 'question', body: 'Waiting' },
        });
        expect(res.status).toBe(201);
      }
      await flaky.update('conversation', {}, { waitingSince: ago(2 * HOUR) });
      await flaky.runDueJobs();
      await flaky.runDueJobs();
      expect(new Set(sent).size).toBe(3);
    } finally {
      await flaky.close();
    }
  });

  it('drops a retried reminder once the customer has been answered', async () => {
    let sends = 0;
    const flaky = createHarness({
      email: {
        async send(message) {
          if (message.kind !== 'agent-reminder') return;
          sends++;
          if (sends === 1) throw new Error('mail provider down');
        },
      },
    });
    try {
      flaky.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
      await flaky.call('GET', 'agent/me', { user: 'agent' });
      flaky.addUser('ada');
      await flaky.call('POST', 'widget/conversations', {
        user: 'ada',
        body: { inbox: 'support', type: 'question', body: 'Waiting' },
      });
      await flaky.update('conversation', {}, { waitingSince: ago(2 * HOUR) });
      await flaky.runDueJobs();
      await flaky.update('conversation', {}, { waitingSince: null });
      await flaky.runDueJobs();
      expect(sends).toBe(1);
    } finally {
      await flaky.close();
    }
  });
});

describe('host links', () => {
  it('asks the host for links with its own ids, and passes only web links on', async () => {
    const asked: unknown[] = [];
    const linked = createHarness({
      links: (contact, company) => {
        asked.push({ contact, company });
        return [
          {
            label: { en: 'Admin', de: 'Verwaltung' },
            url: `https://app.test/users/${contact?.userId ?? company?.orgId}`,
          },
          { label: { en: 'Bad' }, url: 'javascript:alert(1)' },
          { label: { en: 'Broken' }, url: 'not a url' },
        ];
      },
    });
    try {
      linked.addUser('ada', { orgs: [orgA] });
      linked.addUser('agent', { isAgent: true });
      const res = await linked.call('POST', 'widget/conversations', {
        user: 'ada',
        body: {
          inbox: 'support',
          type: 'question',
          body: 'Hi',
          orgId: orgA.id,
        },
      });
      const id = res.data.conversation.id as string;
      const detail = (
        await linked.call('GET', `agent/conversations/${id}`, { user: 'agent' })
      ).data;
      expect(detail.links).toEqual([
        {
          label: { en: 'Admin', de: 'Verwaltung' },
          url: 'https://app.test/users/user-ada',
        },
      ]);
      expect(asked[0]).toMatchObject({
        contact: { email: 'ada@example.test', userId: 'user-ada' },
        company: { orgId: orgA.id, name: orgA.name },
      });

      const company = (
        await linked.call('GET', `agent/companies/${detail.company.id}`, {
          user: 'agent',
        })
      ).data;
      expect(company.links.map((l: { url: string }) => l.url)).toEqual([
        `https://app.test/users/${orgA.id}`,
      ]);
      const contact = (
        await linked.call('GET', `agent/contacts/${detail.contact.id}`, {
          user: 'agent',
        })
      ).data;
      expect(contact.links).toHaveLength(1);
    } finally {
      await linked.close();
    }
  });

  it('shows no links rather than an error when the hook throws', async () => {
    const broken = createHarness({
      links: () => {
        throw new Error('CRM down');
      },
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      broken.addUser('ada');
      broken.addUser('agent', { isAgent: true });
      const res = await broken.call('POST', 'widget/conversations', {
        user: 'ada',
        body: { inbox: 'support', type: 'question', body: 'Hi' },
      });
      const detail = await broken.call(
        'GET',
        `agent/conversations/${res.data.conversation.id}`,
        { user: 'agent' }
      );
      expect(detail.status).toBe(200);
      expect(detail.data.links).toEqual([]);
    } finally {
      error.mockRestore();
      await broken.close();
    }
  });
});

describe('notifications', () => {
  it('tells an agent what colleagues and their customers did, and counts what is new since they last looked', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('lead', { isAgent: true });
    h.addUser('ada');
    const me = (await h.call('GET', 'agent/me', { user: 'agent' })).data.agent
      .id as string;
    await h.call('GET', 'agent/me', { user: 'lead' });
    const first = await open('ada');
    const second = await open('ada');
    const feed = async () =>
      (await h.call('GET', 'agent/notifications', { user: 'agent' })).data as {
        unread: number;
        notifications: { kind: string; reference: string; who: string }[];
      };

    // Taking a conversation yourself is no news, and neither is the message it already had.
    await h.call('PATCH', `agent/conversations/${second.id}`, {
      user: 'agent',
      body: { assigneeId: me },
    });
    expect(await feed()).toEqual({ unread: 0, notifications: [] });

    await h.call('PATCH', `agent/conversations/${first.id}`, {
      user: 'lead',
      body: { assigneeId: me },
    });
    await h.call('POST', `agent/conversations/${first.id}/messages`, {
      user: 'lead',
      body: { body: 'Can you take this?', internal: true, notify: [me] },
    });
    await h.call('POST', `widget/conversations/${first.id}/messages`, {
      user: 'ada',
      body: { body: 'Any news?' },
    });

    const all = await feed();
    expect(all.unread).toBe(3);
    expect(all.notifications.map(n => [n.kind, n.reference, n.who])).toEqual([
      ['reply', first.reference, 'ada'],
      ['mentioned', first.reference, 'lead'],
      ['assigned', first.reference, 'lead'],
    ]);

    await h.call('POST', 'agent/notifications/seen', {
      user: 'agent',
      body: {},
    });
    expect((await feed()).unread).toBe(0);
    await h.call('POST', `widget/conversations/${first.id}/messages`, {
      user: 'ada',
      body: { body: 'Hello?' },
    });
    expect((await feed()).unread).toBe(1);
    expect(
      (await h.call('GET', 'agent/notifications', { user: 'lead' })).data
        .notifications
    ).toEqual([]);
  });

  it('tells every agent about a chat until someone takes it or it is resolved', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('lead', { isAgent: true });
    h.addUser('ada');
    const me = (await h.call('GET', 'agent/me', { user: 'agent' })).data.agent
      .id as string;
    await h.call('GET', 'agent/me', { user: 'lead' });
    const taken = await open('ada', { kind: 'chat' });
    const closed = await open('ada', { kind: 'chat' });
    // A ticket waits in the inbox, not in the bell.
    await open('ada');
    const feed = async (user: string) =>
      (await h.call('GET', 'agent/notifications', { user })).data as {
        unread: number;
        notifications: { kind: string; reference: string; who: string }[];
      };

    for (const user of ['agent', 'lead']) {
      const all = await feed(user);
      expect(all.unread).toBe(2);
      expect(
        all.notifications.map(n => [n.kind, n.reference, n.who]).sort()
      ).toEqual(
        [
          ['chat', closed.reference, 'ada'],
          ['chat', taken.reference, 'ada'],
        ].sort()
      );
    }
    // A customer is still waiting, so having looked does not clear the count.
    await h.call('POST', 'agent/notifications/seen', {
      user: 'agent',
      body: {},
    });
    expect((await feed('agent')).unread).toBe(2);

    await h.call('PATCH', `agent/conversations/${taken.id}`, {
      user: 'agent',
      body: { assigneeId: me },
    });
    await h.call('PATCH', `agent/conversations/${closed.id}`, {
      user: 'lead',
      body: { status: 'resolved' },
    });
    expect(await feed('agent')).toEqual({ unread: 0, notifications: [] });
    expect(await feed('lead')).toEqual({ unread: 0, notifications: [] });
  });

  it('leaves a blocked contact’s chat off the bell', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('ada');
    await h.call('GET', 'agent/me', { user: 'agent' });
    const chat = await open('ada', { kind: 'chat' });
    const contactId = (await h.findOne('conversation', { id: chat.id }))
      ?.contactId;

    await h.call('PATCH', `agent/contacts/${contactId}`, {
      user: 'agent',
      body: { blocked: true },
    });

    expect(
      (await h.call('GET', 'agent/notifications', { user: 'agent' })).data
    ).toEqual({ unread: 0, notifications: [] });
  });
});

describe('saved views', () => {
  beforeEach(async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('lead', { isAgent: true });
    await h.call('GET', 'agent/me', { user: 'agent' });
    await h.call('GET', 'agent/me', { user: 'lead' });
  });

  const save = (user: string, body: Record<string, unknown>) =>
    h.call('POST', 'agent/views', { user, body });
  const views = async (user: string) =>
    (await h.call('GET', 'agent/views', { user })).data.views as {
      id: string;
      name: string;
      query: string;
      shared: boolean;
      count: number;
    }[];

  it('keeps a personal view to its agent and shows a shared one to everyone, with counts', async () => {
    h.addUser('ada');
    h.addUser('bob');
    const urgent = await open('ada');
    await open('bob');
    await h.call('PATCH', `agent/conversations/${urgent.id}`, {
      user: 'agent',
      body: { priority: 'urgent' },
    });

    expect(
      (
        await save('agent', {
          name: 'Unassigned',
          query: 'assignee=none&status=open&page=2',
        })
      ).status
    ).toBe(201);
    expect(
      (
        await save('lead', {
          name: 'Urgent and high',
          query: 'status=any&priority=high',
          shared: true,
        })
      ).status
    ).toBe(201);

    expect(await views('agent')).toMatchObject([
      {
        name: 'Unassigned',
        query: 'status=open&assignee=none',
        shared: false,
        count: 2,
      },
      {
        name: 'Urgent and high',
        query: 'status=any&priority=high',
        shared: true,
        count: 1,
      },
    ]);
    expect((await views('lead')).map(v => v.name)).toEqual(['Urgent and high']);
  });

  it('renames and deletes a view, and finds no view of another agent', async () => {
    const mine = (await save('agent', { name: 'Mine', query: 'assignee=me' }))
      .data.view;
    expect(
      (
        await h.call('PATCH', `agent/views/${mine.id}`, {
          user: 'lead',
          body: { name: 'Taken' },
        })
      ).status
    ).toBe(404);
    await h.call('PATCH', `agent/views/${mine.id}`, {
      user: 'agent',
      body: { name: 'My queue' },
    });
    expect((await views('agent')).map(v => v.name)).toEqual(['My queue']);
    expect(
      (await h.call('DELETE', `agent/views/${mine.id}`, { user: 'agent' }))
        .status
    ).toBe(200);
    expect(await views('agent')).toEqual([]);
  });

  it('refuses a view without a name or with a filter the inbox cannot apply, and views to anyone but an agent', async () => {
    expect((await save('agent', { name: ' ', query: '' })).status).toBe(400);
    expect(
      (
        await save('agent', {
          name: 'Jane',
          query: 'assignee=jane',
          shared: true,
        })
      ).status
    ).toBe(400);
    // One stored before filters were checked still leaves the rest listed.
    await h.support.store.setSetting('views:shared', [
      { id: 'old', name: 'Old link', query: 'assignee=jane' },
    ]);
    await save('agent', { name: 'Mine', query: 'assignee=me' });
    const listed = await h.call('GET', 'agent/views', { user: 'agent' });
    expect(listed.status).toBe(200);
    expect(
      listed.data.views.map((v: { name: string; count: number | null }) => [
        v.name,
        v.count,
      ])
    ).toEqual([
      ['Mine', 0],
      ['Old link', null],
    ]);
    h.addUser('ada');
    expect((await h.call('GET', 'agent/views', { user: 'ada' })).status).toBe(
      403
    );
  });

  it('counts the open conversations of each inbox, assignment and priority, and the snoozed ones', async () => {
    for (const user of ['ada', 'bob', 'cleo', 'dan']) h.addUser(user);
    const mine = await open('ada');
    const later = await open('bob');
    const done = await open('cleo');
    await open('dan');
    const change = (id: string, body: Record<string, unknown>) =>
      h.call('PATCH', `agent/conversations/${id}`, { user: 'agent', body });
    const me = (await h.call('GET', 'agent/me', { user: 'agent' })).data.agent;
    await change(mine.id, {
      assigneeId: me.id,
      priority: 'urgent',
      inbox: 'sales',
    });
    await change(later.id, {
      snoozedUntil: new Date(Date.now() + 3600_000).toISOString(),
    });
    await change(done.id, { status: 'resolved' });

    const counts = async (user: string) =>
      (await h.call('GET', 'agent/views', { user })).data.counts;
    expect(await counts('agent')).toEqual({
      all: 2,
      mine: 1,
      unassigned: 1,
      high: 1,
      snoozed: 1,
      scheduled: 0,
      inboxes: { support: 1, sales: 1 },
    });
    expect((await counts('lead')).mine).toBe(0);
  });
});

describe('deletion', () => {
  it('hard-deletes an organization and its files, and keeps the same person’s other organization', async () => {
    h.addUser('ada', { orgs: [orgA, orgB] });
    const a = await open('ada', { orgId: orgA.id });
    const b = await open('ada', { orgId: orgB.id });
    const upload = await h.call(
      'POST',
      `widget/conversations/${a.id}/attachments`,
      {
        user: 'ada',
        body: { filename: 'a.png', contentType: 'image/png', size: 10 },
      }
    );
    const key = upload.data.upload.fields.key as string;
    h.objects.set(key, new Uint8Array([1]));
    await h.call(
      'POST',
      `widget/conversations/${a.id}/attachments/${upload.data.id}/complete`,
      { user: 'ada', body: {} }
    );

    await h.support.deleteCompany(orgA.id);

    expect(h.objects.has(key)).toBe(false);
    const left = await h.find('conversation');
    expect(left.map(r => r.id)).toEqual([b.id]);
    expect(await h.count('company', { externalOrgId: orgA.id })).toBe(0);
    expect(await h.count('attachment')).toBe(0);
  });

  it('deletes the contacts that belonged only to the organization', async () => {
    h.addUser('ada', { orgs: [orgA] });
    await open('ada', { orgId: orgA.id });
    await h.support.deleteCompany(orgA.id);
    expect(await h.count('contact')).toBe(0);
    expect(await h.count('identity')).toBe(0);
  });

  it('deletes resolved conversations past the retention period, with their files, and keeps the rest', async () => {
    const retained = createHarness({ retentionDays: 30 });
    try {
      for (const user of ['ada', 'bob', 'cleo']) h.addUser(user);
      const expired = await open('ada');
      const stillOpen = await open('bob');
      const recent = await open('cleo');
      await retained.update(
        'conversation',
        { id: expired.id },
        { status: 'resolved', resolvedAt: ago(31 * DAY) }
      );
      await retained.update(
        'conversation',
        { id: stillOpen.id },
        { createdAt: ago(90 * DAY) }
      );
      await retained.update(
        'conversation',
        { id: recent.id },
        { status: 'resolved', resolvedAt: ago(29 * DAY) }
      );
      const key = `support/${expired.id}/log.txt`;
      await retained.storage.put(key, new Uint8Array([1]), 'text/plain');
      await retained.insert('attachment', {
        conversationId: expired.id,
        key,
        filename: 'log.txt',
        contentType: 'text/plain',
        size: 1,
        uploaded: true,
      });

      await retained.support.runJobs();

      const kept = await retained.find('conversation');
      expect(kept.map(c => c.id).sort()).toEqual(
        [stillOpen.id, recent.id].sort()
      );
      expect(retained.objects.has(key)).toBe(false);
    } finally {
      await retained.close();
    }
  });
});

describe('inbound email', () => {
  const mail = (overrides: Partial<InboundMessage> = {}): InboundMessage => ({
    messageId: '<m1@mail.test>',
    from: { address: 'Carol@Example.test', name: 'Carol' },
    to: ['support@devguard.test'],
    subject: 'Login trouble',
    text: 'I cannot log in',
    references: [],
    verified: true,
    automated: false,
    attachments: [],
    ...overrides,
  });

  it('creates one conversation per message even when polled twice', async () => {
    await h.support.handleInbound(mail());
    await h.support.handleInbound(mail());
    expect(await h.count('conversation')).toBe(1);
    expect(await h.count('message')).toBe(1);
  });

  it('threads a reply to the plus address into its conversation', async () => {
    h.addUser('carol', { email: 'carol@example.test' });
    const conversation = await open('carol');
    await h.support.handleInbound(
      mail({
        messageId: '<reply@mail.test>',
        to: [`support+${conversation.reference}@devguard.test`],
        text: 'Thanks',
      })
    );
    const messages = await h.find('message', { body: 'Thanks' });
    expect(messages.map(m => ({ conversationId: m.conversationId }))).toEqual([
      { conversationId: conversation.id },
    ]);
  });

  it('keeps a Message-ID too long for the column, and threads a reply to it', async () => {
    const long = `<${'x'.repeat(300)}@mail.test>`;
    await h.support.handleInbound(mail({ messageId: long }));
    await h.support.handleInbound(mail({ messageId: long }));
    expect(await h.count('conversation')).toBe(1);
    await h.support.handleInbound(
      mail({
        messageId: '<answer@mail.test>',
        inReplyTo: long,
        references: [long],
        text: 'Still broken',
      })
    );
    expect(await h.count('conversation')).toBe(1);
    expect(await h.count('message')).toBe(2);
  });

  it('threads a reply whose References name thousands of messages', async () => {
    await h.support.handleInbound(mail({ messageId: '<first@mail.test>' }));
    const references = Array.from(
      { length: 2500 },
      (_, i) => `<old-${i}@mail.test>`
    ).concat('<first@mail.test>');
    await h.support.handleInbound(
      mail({ messageId: '<late@mail.test>', references, text: 'Again' })
    );
    expect(await h.count('conversation')).toBe(1);
    expect(await h.count('message')).toBe(2);
  });

  it('drops mail from an address longer than any address can be', async () => {
    const from = `${'a'.repeat(250)}@example.test`;
    await h.support.handleInbound(mail({ from: { address: from } }));
    expect(await h.count('conversation')).toBe(0);
  });

  it('does not let another sender post into a thread by its address', async () => {
    h.addUser('carol', { email: 'carol@example.test' });
    const conversation = await open('carol');
    await h.support.handleInbound(
      mail({
        messageId: '<x@mail.test>',
        from: { address: 'mallory@evil.test' },
        to: [`support+${conversation.reference}@devguard.test`],
      })
    );
    expect(await h.count('message', { conversationId: conversation.id })).toBe(
      1
    );
    expect(await h.count('conversation')).toBe(2);
  });

  it('verifies the typed address of a lead who replies by email', async () => {
    const created = await h.call('POST', 'widget/conversations', {
      body: {
        inbox: 'sales',
        type: 'lead',
        body: 'Pricing for 50 seats?',
        email: 'Carol@Example.test',
        name: 'Carol',
      },
    });
    const { reference } = created.data.conversation as { reference: string };

    await h.support.handleInbound(
      mail({
        messageId: '<lead-reply@x>',
        to: [`support+${reference}@devguard.test`],
      })
    );

    expect(
      (
        await h.find(
          'identity',
          { channel: 'email' },
          { orderBy: { verified: 'asc' } }
        )
      ).map(r => ({ verified: r.verified }))
    ).toEqual([{ verified: false }, { verified: true }]);
  });

  it('emails agents when a reply by email reopens a resolved conversation', async () => {
    h.addUser('carol', { email: 'carol@example.test' });
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
    await h.call('GET', 'agent/me', { user: 'agent' });
    const conversation = await open('carol');
    await h.runDueJobs();
    h.emails.length = 0;
    await h.call('PATCH', `agent/conversations/${conversation.id}`, {
      user: 'agent',
      body: { status: 'resolved' },
    });

    await h.support.handleInbound(
      mail({
        messageId: '<reopen@mail.test>',
        to: [`support+${conversation.reference}@devguard.test`],
        text: 'It is back',
      })
    );
    await h.runDueJobs();

    expect(h.emails).toEqual([
      expect.objectContaining({
        kind: 'agent-new',
        to: 'agent@devguard.test',
        body: 'It is back',
        reopened: true,
      }),
    ]);
  });

  it('attaches a DMARC-passing sender to their verified contact but never an unverified one', async () => {
    h.addUser('carol', { email: 'carol@example.test' });
    await open('carol');
    await h.support.handleInbound(
      mail({ messageId: '<a@x>', verified: false })
    );
    expect(await h.count('contact')).toBe(2);
    await h.support.handleInbound(mail({ messageId: '<b@x>', verified: true }));
    expect(await h.count('contact')).toBe(2);
    const contacts = new Set(
      (await h.find('conversation'))
        .map(c => c.contactId)
        .filter(id => id !== null)
    );
    expect(contacts.size).toBe(2);
  });
});

describe('CRM', () => {
  it('validates custom fields against the config', async () => {
    h.addUser('agent', { isAgent: true });
    const created = await h.call('POST', 'agent/contacts', {
      user: 'agent',
      body: { name: 'Dana' },
    });
    const id = created.data.contact.id;
    expect(
      (
        await h.call('PATCH', `agent/contacts/${id}`, {
          user: 'agent',
          body: { custom: { tier: 'bronze' } },
        })
      ).status
    ).toBe(400);
    expect(
      (
        await h.call('PATCH', `agent/contacts/${id}`, {
          user: 'agent',
          body: { custom: { unknown: 'x' } },
        })
      ).status
    ).toBe(400);
    expect(
      (
        await h.call('PATCH', `agent/contacts/${id}`, {
          user: 'agent',
          body: { custom: { tier: 'gold' } },
        })
      ).status
    ).toBe(200);
  });

  it('saves a record whose field, select option or stage the host removed, and keeps refusing new unknown values', async () => {
    h.addUser('agent', { isAgent: true });
    const contact = (
      await h.call('POST', 'agent/contacts', {
        user: 'agent',
        body: { name: 'Dana', leadStage: 'customer' },
      })
    ).data.contact;
    await h.call('PATCH', `agent/contacts/${contact.id}`, {
      user: 'agent',
      body: { custom: { tier: 'gold' } },
    });
    const deal = (
      await h.call('POST', 'agent/deals', {
        user: 'agent',
        body: { title: 'Pilot', stage: 'proposal' },
      })
    ).data.deal;
    const later = createHarness({
      leadStages: ['lead'],
      dealStages: ['new', 'won'],
      customFields: {
        contact: [
          {
            key: 'tier',
            label: { en: 'Tier', de: 'Stufe', fr: 'Niveau' },
            type: 'select',
            options: ['silver'],
          },
        ],
      },
    });
    later.addUser('agent', { isAgent: true });
    try {
      const patch = (path: string, body: unknown) =>
        later.call('PATCH', path, { user: 'agent', body });
      expect(
        (
          await patch(`agent/contacts/${contact.id}`, {
            name: 'Dana Rossi',
            leadStage: 'customer',
            custom: { tier: 'gold' },
          })
        ).status
      ).toBe(200);
      expect(
        (
          await patch(`agent/deals/${deal.id}`, {
            title: 'Pilot 2',
            stage: 'proposal',
          })
        ).status
      ).toBe(200);
      for (const [path, body] of [
        [`agent/contacts/${contact.id}`, { leadStage: 'churned' }],
        [`agent/contacts/${contact.id}`, { custom: { tier: 'bronze' } }],
        [`agent/contacts/${contact.id}`, { custom: { tier: 'gold', size: 3 } }],
        [`agent/deals/${deal.id}`, { stage: 'qualified' }],
      ] as const) {
        expect((await patch(path, body)).status).toBe(400);
      }
      expect(
        (await h.find('contact')).map(c => ({
          name: c.name,
          leadStage: c.leadStage,
          custom: c.custom,
        }))
      ).toEqual([
        {
          name: 'Dana Rossi',
          leadStage: 'customer',
          custom: { tier: 'gold' },
        },
      ]);
      expect(
        (await h.find('deal')).map(d => ({ title: d.title, stage: d.stage }))
      ).toEqual([{ title: 'Pilot 2', stage: 'proposal' }]);
    } finally {
      await later.close();
    }
  });

  it('moves a deal between stages', async () => {
    h.addUser('agent', { isAgent: true });
    const deal = await h.call('POST', 'agent/deals', {
      user: 'agent',
      body: { title: 'Pilot', value: 12000 },
    });
    expect(deal.data.deal.stage).toBe('new');
    await h.update('deal', {}, { stageChangedAt: ago(3 * DAY) });
    await h.call('PATCH', `agent/deals/${deal.data.deal.id}`, {
      user: 'agent',
      body: { stage: 'proposal' },
    });
    const [row] = await h.find('deal');
    expect({
      stage: row?.stage,
      recent: (row?.stageChangedAt?.getTime() ?? 0) > ago(MINUTE).getTime(),
    }).toMatchObject({ stage: 'proposal', recent: true });
    expect(
      (
        await h.call('PATCH', `agent/deals/${deal.data.deal.id}`, {
          user: 'agent',
          body: { stage: 'bogus' },
        })
      ).status
    ).toBe(400);
  });

  it('drops a tracked event for an unknown user without creating a contact', async () => {
    expect(
      await h.support.track({
        externalUserId: 'user-ghost',
        event: 'org_created',
      })
    ).toBe(false);
    expect(await h.count('contact')).toBe(0);
  });

  it('records a tracked event on a known user’s timeline', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    await open('ada');
    expect(
      await h.support.track({
        externalUserId: 'user-ada',
        event: 'plan_changed',
      })
    ).toBe(true);
    const [contact] = await h.find('contact');
    const res = await h.call('GET', `agent/contacts/${contact?.id}`, {
      user: 'agent',
    });
    expect(res.data.timeline.map((t: { kind: string }) => t.kind)).toEqual(
      expect.arrayContaining(['event', 'conversation'])
    );
  });

  it('merges two contacts into one', async () => {
    h.addUser('agent', { isAgent: true });
    const a = await h.call('POST', 'agent/contacts', {
      user: 'agent',
      body: { name: 'A' },
    });
    const b = await h.call('POST', 'agent/contacts', {
      user: 'agent',
      body: { name: 'B' },
    });
    await h.call('POST', `agent/contacts/${a.data.contact.id}/merge`, {
      user: 'agent',
      body: { sourceId: b.data.contact.id },
    });
    expect(await h.count('contact')).toBe(1);
  });

  it("keeps the source's tags, lead stage, custom values and locale on a contact merge", async () => {
    h.addUser('agent', { isAgent: true });
    const { store } = h.support;
    const target = await store.createContact({
      name: 'Kept',
      tags: ['trial'],
      custom: { plan: 'pro' },
    });
    const source = await store.createContact({
      name: 'Imported',
      tags: ['vip', 'trial'],
      leadStage: 'qualified',
      custom: { plan: 'free', seats: 5 },
      locale: 'de',
    });

    await h.call('POST', `agent/contacts/${target.id}/merge`, {
      user: 'agent',
      body: { sourceId: source.id },
    });

    const merged = await store.getContact(target.id);
    expect({
      tags: merged?.tags,
      leadStage: merged?.leadStage,
      custom: merged?.custom,
      locale: merged?.locale,
    }).toEqual({
      tags: ['trial', 'vip'],
      leadStage: 'qualified',
      custom: { plan: 'pro', seats: 5 },
      locale: 'de',
    });
  });

  it('offers a filed contact its own company rather than one to create', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const { store } = h.support;
    const conversation = await open('ada');
    const contactId = (await store.getConversation(conversation.id))
      ?.contactId as string;
    const company = await store.createCompany({ name: 'Acme' });
    await store.updateContact(contactId, { companyId: company.id });

    const res = await h.call('GET', `agent/conversations/${conversation.id}`, {
      user: 'agent',
    });
    expect(res.data.company).toBeNull();
    expect(res.data.suggestedCompany).toMatchObject({ id: company.id });
  });

  it('stops sharing a conversation that moves to another company', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const { store } = h.support;
    const conversation = await open('ada', { body: 'shared' });
    const first = await store.createCompany({ name: 'First' });
    const second = await store.createCompany({ name: 'Second' });
    await store.updateConversation(conversation.id, {
      companyId: first.id,
      sharedWithCompany: true,
    });
    await h.call('PATCH', `agent/conversations/${conversation.id}`, {
      user: 'agent',
      body: { companyId: second.id },
    });
    expect(await store.getConversation(conversation.id)).toMatchObject({
      companyId: second.id,
      sharedWithCompany: false,
    });
  });

  it('lists urgent and high first when sorted by priority', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const older = await open('ada', { body: 'waiting longest' });
    const urgent = await open('ada', { body: 'on fire' });
    await h.support.store.updateConversation(urgent.id, { priority: 'urgent' });
    const list = async (sort: string) =>
      (
        await h.call('GET', `agent/conversations?sort=${sort}`, {
          user: 'agent',
        })
      ).data.conversations.map((c: { id: string }) => c.id);
    expect(await list('waiting')).toEqual([older.id, urgent.id]);
    expect(await list('priority')).toEqual([urgent.id, older.id]);
  });

  it('keeps a deal when its contact is deleted', async () => {
    h.addUser('agent', { isAgent: true });
    const contact = await h.call('POST', 'agent/contacts', {
      user: 'agent',
      body: { name: 'Leaving' },
    });
    await h.call('POST', 'agent/deals', {
      user: 'agent',
      body: { title: 'Pilot', contactId: contact.data.contact.id },
    });
    await h.call('DELETE', `agent/contacts/${contact.data.contact.id}`, {
      user: 'agent',
    });
    expect(await h.count('deal', { contactId: null })).toBe(1);
  });

  it('deletes a contact with a bodiless DELETE, but not from another origin', async () => {
    h.addUser('agent', { isAgent: true });
    const created = await h.call('POST', 'agent/contacts', {
      user: 'agent',
      body: { name: 'Gone' },
    });
    const path = `agent/contacts/${created.data.contact.id}`;
    const foreign = await h.call('DELETE', path, {
      user: 'agent',
      headers: { origin: 'https://evil.example' },
    });
    expect(foreign.status).toBe(403);
    expect((await h.call('DELETE', path, { user: 'agent' })).status).toBe(200);
    expect(await h.count('contact')).toBe(0);
  });
});

describe('AI', () => {
  it('stores triage as a suggestion and applies it only on accept', async () => {
    const ai = createHarness({
      ai: {
        async generate<T>({ schema }: { schema: z.ZodType<T> }) {
          const shape = (
            schema as unknown as { shape: Record<string, unknown> }
          ).shape;
          return (
            'duplicates' in shape
              ? { duplicates: [] }
              : {
                  type: 'bug',
                  priority: 'high',
                  title: 'Export fails',
                  summary: 's',
                }
          ) as T;
        },
      },
    });
    try {
      ai.addUser('ada');
      ai.addUser('agent', { isAgent: true });
      const res = await ai.call('POST', 'widget/conversations', {
        user: 'ada',
        body: { inbox: 'support', type: 'question', body: 'export fails' },
      });
      await ai.runDueJobs();
      const id = res.data.conversation.id;
      const before = await ai.call('GET', `agent/conversations/${id}`, {
        user: 'agent',
      });
      expect(before.data.conversation.type).toBe('question');
      expect(before.data.conversation.aiSuggestion).toMatchObject({
        type: 'bug',
        priority: 'high',
      });

      await ai.call('POST', `agent/conversations/${id}/suggestion`, {
        user: 'agent',
        body: { action: 'accept' },
      });
      const after = await ai.call('GET', `agent/conversations/${id}`, {
        user: 'agent',
      });
      expect(after.data.conversation).toMatchObject({
        type: 'bug',
        priority: 'high',
        subject: 'Export fails',
      });
      const mine = await ai.call('GET', `widget/conversations/${id}`, {
        user: 'ada',
      });
      expect(mine.data.conversation.subject).toBe('export fails');
    } finally {
      await ai.close();
    }
  });

  it('does only what the team left on in the AI settings', async () => {
    const asked: string[] = [];
    const ai = createHarness({
      ai: {
        async generate<T>({ schema }: { schema: z.ZodType<T> }) {
          const shape = (
            schema as unknown as { shape: Record<string, unknown> }
          ).shape;
          const kind =
            'duplicates' in shape
              ? 'duplicates'
              : 'reply' in shape
                ? 'reply'
                : 'triage';
          asked.push(kind);
          return (
            kind === 'duplicates'
              ? { duplicates: [] }
              : kind === 'reply'
                ? { reply: 'Shorter.' }
                : {
                    type: 'bug',
                    priority: 'high',
                    title: 'Export fails',
                    summary: 'The export errors.',
                  }
          ) as T;
        },
      },
    });
    try {
      ai.addUser('ada');
      ai.addUser('agent', { isAgent: true });
      const settings = async () =>
        (await ai.call('GET', 'agent/settings', { user: 'agent' })).data.ai;
      expect(Object.values(await settings())).toEqual([
        true,
        true,
        true,
        true,
        true,
        true,
      ]);
      expect(
        (
          await ai.call('PUT', 'agent/settings', {
            user: 'agent',
            body: { ai: { title: false, draft: false } },
          })
        ).status
      ).toBe(200);
      const me = await ai.call('GET', 'agent/me', { user: 'agent' });
      expect(me.data.aiFeatures).toEqual({
        classify: true,
        title: false,
        summary: true,
        duplicates: true,
        draft: false,
        rewrite: true,
      });

      const first = await ai.call('POST', 'widget/conversations', {
        user: 'ada',
        body: { inbox: 'support', type: 'question', body: 'export fails' },
      });
      await ai.runDueJobs();
      const id = first.data.conversation.id;
      const stored = await ai.support.store.getConversation(id);
      expect(stored?.aiSuggestion).toEqual({
        type: 'bug',
        priority: 'high',
        summary: 'The export errors.',
        duplicates: [],
      });
      const draft = await ai.call('POST', `agent/conversations/${id}/draft`, {
        user: 'agent',
        body: {},
      });
      expect(draft.status).toBe(403);
      const rewrite = await ai.call('POST', `agent/conversations/${id}/draft`, {
        user: 'agent',
        body: { mode: 'shorten', text: 'A long reply.' },
      });
      expect(rewrite.data.text).toBe('Shorter.');

      // Turned off later, a stored suggestion loses that part and accepting it changes nothing there.
      await ai.call('PUT', 'agent/settings', {
        user: 'agent',
        body: {
          ai: { classify: false, summary: false, duplicates: false },
        },
      });
      const detail = await ai.call('GET', `agent/conversations/${id}`, {
        user: 'agent',
      });
      expect(detail.data.conversation.aiSuggestion).toEqual({
        duplicates: [],
      });
      await ai.call('POST', `agent/conversations/${id}/suggestion`, {
        user: 'agent',
        body: { action: 'accept' },
      });
      expect(await ai.support.store.getConversation(id)).toMatchObject({
        type: 'question',
        priority: 'normal',
      });

      asked.length = 0;
      const second = await ai.call('POST', 'widget/conversations', {
        user: 'ada',
        body: { inbox: 'support', type: 'question', body: 'login loops' },
      });
      await ai.runDueJobs();
      expect(asked).toEqual([]);
      expect(
        (await ai.support.store.getConversation(second.data.conversation.id))
          ?.aiSuggestion
      ).toBeNull();
    } finally {
      await ai.close();
    }
  });

  it('keeps an agent’s own title when a suggestion is accepted', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    await h.support.store.updateConversation(conversation.id, {
      title: 'Agent title',
      aiSuggestion: { type: 'bug', title: 'AI title' },
    });

    await h.call('POST', `agent/conversations/${conversation.id}/suggestion`, {
      user: 'agent',
      body: { action: 'accept' },
    });

    expect(
      await h.support.store.getConversation(conversation.id)
    ).toMatchObject({ title: 'Agent title', type: 'bug' });
  });

  it('looks for duplicates by what the customer wrote, not by the transcript labels', async () => {
    const asked: string[] = [];
    const ai = createHarness({
      ai: {
        async generate<T>({
          schema,
          prompt,
        }: {
          schema: z.ZodType<T>;
          prompt: string;
        }) {
          const shape = (
            schema as unknown as { shape: Record<string, unknown> }
          ).shape;
          if ('duplicates' in shape) {
            asked.push(prompt);
            return { duplicates: [] } as T;
          }
          return {
            type: 'bug',
            priority: 'normal',
            title: 't',
            summary: 's',
          } as T;
        },
      },
    });
    try {
      ai.addUser('ada');
      const post = (subject: string, body: string) =>
        ai.call('POST', 'widget/conversations', {
          user: 'ada',
          body: { inbox: 'support', type: 'question', subject, body },
        });
      await post('Customer support hours', 'When is customer support open?');
      await ai.runDueJobs();
      await post('CSV export fails', 'The export button errors');
      await ai.runDueJobs();
      // Nothing in common but the words a transcript puts before each message.
      expect(asked).toEqual([]);
    } finally {
      await ai.close();
    }
  });

  it('finds a duplicate candidate by full-text search', async () => {
    h.addUser('ada');
    const first = await open('ada', {
      subject: 'CSV export broken',
      body: 'CSV export throws an error',
    });
    await open('ada', {
      subject: 'Invoice address',
      body: 'Change billing address',
    });
    const third = await open('ada', {
      subject: 'Export to CSV fails',
      body: 'the csv export errors',
    });
    const conversation = await h.support.store.getConversation(third.id);
    if (!conversation) throw new Error('missing');
    const candidates = await h.support.store.findDuplicateCandidates(
      conversation,
      'Export to CSV fails the csv export errors'
    );
    expect(candidates[0]?.id).toBe(first.id);
  });
});

describe('job isolation', () => {
  it('still runs queued jobs when an earlier step fails', async () => {
    const store = h.support.store;
    const claimReminders = store.claimReminders;
    store.claimReminders = async () => {
      throw new Error('reminders down');
    };
    try {
      await store.enqueueJob('ai-triage', { conversationId: randomUUID() });
      const report = await h.support.runJobs();
      expect(report).toMatchObject({ jobs: 1, errors: ['reminders'] });
    } finally {
      store.claimReminders = claimReminders;
    }
  });
});

describe('organization events', () => {
  it('records an organization event on its company', async () => {
    h.addUser('agent', { isAgent: true });
    expect(
      await h.support.track({
        externalOrgId: 'org-z',
        event: 'plan_changed',
        props: { to: 'business' },
      })
    ).toBe(true);
    const list = await h.call('GET', 'agent/companies', { user: 'agent' });
    const company = list.data.companies[0];
    expect(company.externalOrgId).toBe('org-z');
    const detail = await h.call('GET', `agent/companies/${company.id}`, {
      user: 'agent',
    });
    expect(detail.data.timeline).toEqual([
      expect.objectContaining({ kind: 'event', title: 'plan_changed' }),
    ]);
  });
});

describe('inbound threading trust', () => {
  it('opens a new conversation for a forged sender that fails DMARC', async () => {
    h.addUser('carol', { email: 'carol@example.test' });
    const conversation = await open('carol');
    await h.support.handleInbound({
      messageId: '<forged@mail.test>',
      from: { address: 'carol@example.test' },
      to: [`support+${conversation.reference}@devguard.test`],
      subject: 'Re',
      text: 'forged',
      references: [],
      verified: false,
      automated: false,
      attachments: [],
    });
    expect(await h.count('message', { conversationId: conversation.id })).toBe(
      1
    );
  });
});

describe('jobs route', () => {
  it('accepts the scheduler’s trailing-slash POST without a JSON body', async () => {
    const res = await h.support.handler(
      new Request('https://app.test/api/helpdesk/jobs/', {
        method: 'POST',
        headers: { authorization: 'Bearer jobs-secret' },
      })
    );
    expect(res.status).toBe(200);
  });
});

describe('customer-facing status', () => {
  it('waits on the customer after a public reply and on the team after theirs', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    const status = async () => (await h.find('conversation'))[0]?.status;

    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'note', internal: true },
    });
    expect(await status()).toBe('open');
    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'Does that help?' },
    });
    expect(await status()).toBe('pending');
    await h.call('POST', `widget/conversations/${conversation.id}/messages`, {
      user: 'ada',
      body: { body: 'Not quite' },
    });
    expect(await status()).toBe('open');
  });

  it('leaves a read thread read when the team adds a note', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'Does that help?' },
    });
    await h.call('POST', `widget/conversations/${conversation.id}/seen`, {
      user: 'ada',
      body: {},
    });

    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'note', internal: true },
    });

    const session = await h.call('GET', 'widget/session', { user: 'ada' });
    expect(session.data.conversations).toEqual([
      expect.objectContaining({ id: conversation.id, unread: false }),
    ]);
  });

  it('sends a receipt to someone who wrote into a receipt inbox', async () => {
    const receipts = createHarness({
      inboxes: { sales: { public: true, receipt: true } },
    });
    try {
      await receipts.call('POST', 'widget/conversations', {
        body: {
          inbox: 'sales',
          type: 'lead',
          body: 'Pricing?',
          email: 'p@x.test',
        },
      });
      await receipts.runDueJobs();
      expect(receipts.emails).toEqual([
        expect.objectContaining({ kind: 'customer-receipt', to: 'p@x.test' }),
      ]);
      // The address is unproven, so nothing the sender typed goes back out.
      expect(JSON.stringify(receipts.emails)).not.toContain('Pricing?');
    } finally {
      await receipts.close();
    }
  });
});

describe('contact list', () => {
  it('counts each contact’s conversations', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    await open('ada');
    await open('ada');
    const res = await h.call('GET', 'agent/contacts', { user: 'agent' });
    expect(res.data.contacts[0]).toMatchObject({ conversationCount: 2 });
  });

  it('marks the team among contacts and keeps captured context off company pages', async () => {
    h.addUser('agent', { isAgent: true, email: 'angelo@devguard.test' });
    h.addUser('ada');
    await h.call('GET', 'agent/me', { user: 'agent' });
    await h.call('POST', 'agent/contacts', {
      user: 'agent',
      body: { name: 'Angelo', email: 'angelo@devguard.test' },
    });
    await open('ada');
    const list = await h.call('GET', 'agent/contacts', { user: 'agent' });
    const team = list.data.contacts.filter(
      (c: { isTeam: boolean }) => c.isTeam
    );
    expect(team.map((c: { email: string }) => c.email)).toEqual([
      'angelo@devguard.test',
    ]);

    const company = await h.support.store.createCompany({ name: 'Acme' });
    const [ada] = await h.find('contact', { email: 'ada@example.test' });
    await h.support.store.updateContact(ada?.id as string, {
      companyId: company.id,
    });
    const detail = await h.call('GET', `agent/companies/${company.id}`, {
      user: 'agent',
    });
    expect(detail.data.contacts[0]).toHaveProperty('source');
    expect(detail.data.contacts[0]).not.toHaveProperty('firstContext');
  });

  it('names the contact of a conversation on its company page, and nothing else about them', async () => {
    const org = { id: 'org-acme', name: 'Acme' };
    h.addUser('ada', { orgs: [org] });
    h.addUser('agent', { isAgent: true });
    await h.call('POST', 'widget/conversations', {
      user: 'ada',
      body: { inbox: 'support', type: 'question', body: 'Hi', orgId: org.id },
    });
    const [ada] = await h.find('contact', { email: 'ada@example.test' });
    const detail = await h.call('GET', `agent/companies/${ada?.companyId}`, {
      user: 'agent',
    });
    expect(
      detail.data.conversations.map((c: { contact: unknown }) => c.contact)
    ).toEqual([{ id: ada?.id, name: ada?.name, email: 'ada@example.test' }]);
  });

  it('answers a long search full of hyphens', async () => {
    h.addUser('agent', { isAgent: true });
    const res = await h.call(
      'GET',
      `agent/conversations?q=${'A-'.repeat(1500)}1`,
      { user: 'agent' }
    );
    expect(res.status).toBe(200);
    expect(res.data.conversations).toEqual([]);
  });

  it('answers a reference search longer than any number', async () => {
    h.addUser('agent', { isAgent: true });
    const res = await h.call('GET', 'agent/conversations?q=DG-99999999999', {
      user: 'agent',
    });
    expect(res.status).toBe(200);
  });
});

describe('reopening', () => {
  it('counts a reopened conversation as waiting when the customer spoke last', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const conversation = await open('ada');
    const waiting = async () =>
      (await h.call('GET', 'agent/unread', { user: 'agent' })).data.waiting;
    expect(await waiting()).toBe(1);
    const path = `agent/conversations/${conversation.id}`;
    await h.call('PATCH', path, {
      user: 'agent',
      body: { status: 'resolved' },
    });
    expect(await waiting()).toBe(0);
    await h.call('PATCH', path, { user: 'agent', body: { status: 'open' } });
    expect(await waiting()).toBe(1);
  });

  it('emails agents once when a customer reopens a resolved conversation', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
    await h.call('GET', 'agent/me', { user: 'agent' });
    const conversation = await open('ada');
    await h.runDueJobs();
    h.emails.length = 0;
    await h.call('PATCH', `agent/conversations/${conversation.id}`, {
      user: 'agent',
      body: { status: 'resolved' },
    });
    const write = (body: string) =>
      h.call('POST', `widget/conversations/${conversation.id}/messages`, {
        user: 'ada',
        body: { body },
      });

    await write('still broken');
    await write('and now it crashes');
    await h.runDueJobs();

    expect(h.emails).toEqual([
      expect.objectContaining({
        kind: 'agent-new',
        to: 'agent@devguard.test',
        reference: conversation.reference,
        body: 'still broken',
        reopened: true,
      }),
    ]);
  });
});

describe('agents in the widget', () => {
  it('tells an agent what waits in the inbox, and a customer nothing', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    await open('ada');
    const session = (user: string) =>
      h.call('GET', 'widget/session?inbox=support', { user });
    expect((await session('agent')).data.agent).toMatchObject({
      waiting: 1,
      url: expect.stringMatching(/\/conversations\/$/),
    });
    expect((await session('ada')).data.agent).toBeNull();
  });
});

describe('settings', () => {
  it('gives the widget the confirmation text set in the admin', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('ada');
    const session = (locale: string) =>
      h.call('GET', `widget/session?inbox=support&locale=${locale}`, {
        user: 'ada',
      });
    expect((await session('de')).data.confirmation).toBeNull();

    await h.call('PUT', 'agent/settings', {
      user: 'agent',
      body: { confirmation: { de: 'Danke! Antwort an {email}.', en: '' } },
    });
    expect((await session('de')).data.confirmation).toBe(
      'Danke! Antwort an {email}.'
    );
    expect((await session('en')).data.confirmation).toBeNull();
    const saved = await h.call('GET', 'agent/settings', { user: 'agent' });
    expect(saved.data.confirmation.de).toBe('Danke! Antwort an {email}.');
  });

  it('mails new requests to the chosen team members, and to everyone seen lately once none are left', async () => {
    h.addUser('ada');
    for (const user of ['agent', 'bea', 'old']) {
      h.addUser(user, { isAgent: true });
      await h.call('GET', 'agent/me', { user });
    }
    await h.update('agent', { name: 'old' }, { lastSeenAt: ago(60 * DAY) });
    const id = Object.fromEntries(
      (await h.find('agent', {})).map(a => [a.name, a.id as string])
    );
    const mailed = async () => {
      h.emails.length = 0;
      await open('ada');
      await h.runDueJobs();
      return h.emails
        .filter(e => e.kind === 'agent-new')
        .map(e => e.to)
        .sort();
    };
    expect(await mailed()).toEqual(['agent@example.test', 'bea@example.test']);

    await h.call('PUT', 'agent/settings', {
      user: 'agent',
      body: { recipients: [id.bea, id.old, id.bea] },
    });
    expect(
      (await h.call('GET', 'agent/settings', { user: 'agent' })).data.recipients
    ).toEqual([id.bea, id.old]);
    // Chosen, so mailed even after 60 days away.
    expect(await mailed()).toEqual(['bea@example.test', 'old@example.test']);

    for (const gone of [id.bea, id.old]) {
      await h.call('DELETE', `agent/agents/${gone}`, { user: 'agent' });
    }
    expect(await mailed()).toEqual(['agent@example.test']);

    await h.call('PUT', 'agent/settings', {
      user: 'agent',
      body: { recipients: [] },
    });
    expect(
      (await h.call('GET', 'agent/settings', { user: 'agent' })).data.recipients
    ).toEqual([]);
  });

  it('keeps the French and Italian confirmation text', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('ada');
    await h.call('PUT', 'agent/settings', {
      user: 'agent',
      body: { confirmation: { fr: 'Merci !', it: 'Grazie!' } },
    });
    const session = await h.call(
      'GET',
      'widget/session?inbox=support&locale=it',
      { user: 'ada' }
    );
    expect(session.data.confirmation).toBe('Grazie!');
    const saved = await h.call('GET', 'agent/settings', { user: 'agent' });
    expect(saved.data.confirmation).toEqual({ fr: 'Merci !', it: 'Grazie!' });
  });

  const notice = {
    enabled: true,
    until: null,
    inboxes: [],
    title: { en: 'Maintenance tonight' },
    text: { en: 'We are offline from **22:00**.' },
  };
  const saveNotice = (change: object) =>
    h.call('PUT', 'agent/settings', {
      user: 'agent',
      body: { notice: { ...notice, ...change } },
    });
  const noticeIn = async (inbox: string, locale = 'en') =>
    (await h.call('GET', `widget/session?inbox=${inbox}&locale=${locale}`)).data
      .notice;

  it('shows the notice in the inboxes it is for, and in all of them when none are named', async () => {
    h.addUser('agent', { isAgent: true });
    expect(await noticeIn('support')).toBeNull();

    await saveNotice({ inboxes: ['sales'] });
    expect(await noticeIn('sales')).toEqual({
      lang: 'en',
      title: 'Maintenance tonight',
      text: 'We are offline from **22:00**.',
    });
    expect(await noticeIn('support')).toBeNull();

    await saveNotice({ inboxes: [] });
    expect(await noticeIn('sales')).not.toBeNull();
    expect(await noticeIn('support')).not.toBeNull();
    expect(await noticeIn('nowhere')).toBeNull();
  });

  it('keeps a notice from the widget once it is off, past its end or empty', async () => {
    h.addUser('agent', { isAgent: true });
    await saveNotice({ until: ago(-HOUR).toISOString() });
    expect(await noticeIn('support')).not.toBeNull();

    await saveNotice({ until: ago(HOUR).toISOString() });
    expect(await noticeIn('support')).toBeNull();
    await saveNotice({ enabled: false });
    expect(await noticeIn('support')).toBeNull();
    await saveNotice({ title: { en: ' ' }, text: {} });
    expect(await noticeIn('support')).toBeNull();
  });

  it('gives a visitor the notice in their language, or else in one it has', async () => {
    h.addUser('agent', { isAgent: true });
    await saveNotice({ title: { de: 'Wartung' }, text: { fr: 'Entretien.' } });
    expect(await noticeIn('support', 'fr')).toEqual({
      lang: 'fr',
      title: '',
      text: 'Entretien.',
    });
    expect(await noticeIn('support', 'it')).toEqual({
      lang: 'de',
      title: 'Wartung',
      text: '',
    });
  });

  it('refuses a notice for an unknown inbox or over the length, and keeps the one it had', async () => {
    h.addUser('agent', { isAgent: true });
    await saveNotice({});
    for (const wrong of [
      { inboxes: ['nowhere'] },
      { title: { en: 'x'.repeat(121) } },
      { text: { en: 'x'.repeat(1001) } },
      { until: 'tomorrow' },
    ]) {
      expect((await saveNotice(wrong)).status).toBe(400);
    }
    const saved = await h.call('GET', 'agent/settings', { user: 'agent' });
    expect(saved.data.notice).toEqual(notice);
  });
});

describe('canned replies', () => {
  it('adds, edits and deletes a canned reply', async () => {
    h.addUser('agent', { isAgent: true });
    const created = await h.call('POST', 'agent/canned', {
      user: 'agent',
      body: { title: 'Refund', body: 'We refunded you.', locale: 'en' },
    });
    expect(created.status).toBe(201);
    const id = created.data.reply.id;

    const edited = await h.call('PATCH', `agent/canned/${id}`, {
      user: 'agent',
      body: { title: 'Refund issued', body: 'Your refund is on its way.' },
    });
    expect(edited.status).toBe(200);
    expect(await h.find('canned_reply', { id })).toEqual([
      expect.objectContaining({
        title: 'Refund issued',
        body: 'Your refund is on its way.',
        locale: null,
      }),
    ]);

    const missing = await h.call(
      'PATCH',
      'agent/canned/00000000-0000-0000-0000-000000000000',
      { user: 'agent', body: { title: 't', body: 'b' } }
    );
    expect(missing.status).toBe(404);

    await h.call('DELETE', `agent/canned/${id}`, { user: 'agent' });
    expect(await h.count('canned_reply')).toBe(0);
  });
});

describe('away', () => {
  it('promises a return date while everyone who answers is away', async () => {
    h.addUser('agent', { isAgent: true });
    await h.call('GET', 'agent/me', { user: 'agent' });
    const session = () =>
      h.call('GET', 'widget/session?inbox=support', { user: 'ada' });
    h.addUser('ada');
    expect((await session()).data.awayUntil).toBeNull();

    const until = new Date(Date.now() + 3 * 86_400_000).toISOString();
    await h.call('PATCH', 'agent/me', {
      user: 'agent',
      body: { awayUntil: until },
    });
    expect((await session()).data.awayUntil).toBe(until);

    await h.call('PATCH', 'agent/me', {
      user: 'agent',
      body: { awayUntil: null },
    });
    expect((await session()).data.awayUntil).toBeNull();
  });
});

describe('tags', () => {
  it('stores tags lower-cased once each and filters the inbox by one', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const billing = await open('ada');
    await open('ada');
    const res = await h.call('PATCH', `agent/conversations/${billing.id}`, {
      user: 'agent',
      body: { tags: [' Billing', 'billing', 'Bug-1234'] },
    });
    expect(res.status).toBe(200);
    expect((await h.support.store.getConversation(billing.id))?.tags).toEqual([
      'billing',
      'bug-1234',
    ]);

    const list = async (query: string) =>
      (
        await h.call('GET', `agent/conversations?${query}`, {
          user: 'agent',
        })
      ).data.conversations.map((c: { id: string; tags: string[] }) => [
        c.id,
        c.tags,
      ]);
    expect(await list('tag=BILLING')).toEqual([
      [billing.id, ['billing', 'bug-1234']],
    ]);
    expect(await list('tag=refunds')).toEqual([]);
    expect(await list('')).toHaveLength(2);
  });

  it('refuses a tag longer than fifty characters', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const { id } = await open('ada');
    const res = await h.call('PATCH', `agent/conversations/${id}`, {
      user: 'agent',
      body: { tags: ['x'.repeat(51)] },
    });
    expect(res.status).toBe(400);
  });

  it('suggests the most-used tags first', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    for (const tags of [['billing', 'vip'], ['billing'], ['onboarding']]) {
      const { id } = await open('ada');
      await h.call('PATCH', `agent/conversations/${id}`, {
        user: 'agent',
        body: { tags },
      });
    }
    const res = await h.call('GET', 'agent/tags', { user: 'agent' });
    expect(res.data.tags).toEqual(['billing', 'onboarding', 'vip']);
  });
});

describe('snooze', () => {
  const later = () => new Date(Date.now() + 86_400_000).toISOString();
  const state = async () => {
    const [row] = await h.find('conversation');
    return row && { status: row.status, snoozedUntil: row.snoozedUntil };
  };
  const snooze = async (id: string, snoozedUntil: string | null) =>
    h.call('PATCH', `agent/conversations/${id}`, {
      user: 'agent',
      body: { snoozedUntil },
    });

  beforeEach(() => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
  });

  it('parks a conversation as pending until the time, lists it as snoozed and wakes it in runJobs', async () => {
    const conversation = await open('ada');
    const until = later();
    expect((await snooze(conversation.id, until)).status).toBe(200);
    expect(
      (await h.find('conversation', { snoozedUntil: new Date(until) })).map(
        r => ({ status: r.status })
      )
    ).toEqual([{ status: 'pending' }]);
    const list = await h.call('GET', 'agent/conversations?status=snoozed', {
      user: 'agent',
    });
    expect(list.data.conversations.map((c: { id: string }) => c.id)).toEqual([
      conversation.id,
    ]);
    expect(
      (
        await h.call('GET', 'agent/conversations?status=open', {
          user: 'agent',
        })
      ).data.conversations
    ).toEqual([]);

    await h.support.runJobs();
    expect((await state())?.status).toBe('pending');

    await h.update('conversation', {}, { snoozedUntil: ago(MINUTE) });
    const report = await h.support.runJobs();
    expect(report.woken).toBe(1);
    expect(await state()).toEqual({ status: 'open', snoozedUntil: null });
  });

  it('never reopens a resolved conversation with a stale snooze', async () => {
    const conversation = await open('ada');
    await snooze(conversation.id, later());
    await h.call('PATCH', `agent/conversations/${conversation.id}`, {
      user: 'agent',
      body: { status: 'resolved' },
    });
    expect(await state()).toEqual({ status: 'resolved', snoozedUntil: null });

    await h.update('conversation', {}, { snoozedUntil: ago(MINUTE) });
    await h.support.runJobs();
    expect(await state()).toEqual({ status: 'resolved', snoozedUntil: null });
  });

  it('wakes on a customer reply', async () => {
    const conversation = await open('ada');
    await snooze(conversation.id, later());
    await h.call('POST', `widget/conversations/${conversation.id}/messages`, {
      user: 'ada',
      body: { body: 'upgrade done early' },
    });
    expect(await state()).toEqual({ status: 'open', snoozedUntil: null });
  });

  it('holds back the waiting reminder while snoozed', async () => {
    await h.call('GET', 'agent/me', { user: 'agent' });
    const conversation = await open('ada');
    await snooze(conversation.id, later());
    await h.update('conversation', {}, { waitingSince: ago(2 * HOUR) });
    await h.runDueJobs();
    expect(h.emails.filter(e => e.kind === 'agent-reminder')).toEqual([]);

    await snooze(conversation.id, null);
    await h.runDueJobs();
    expect(h.emails.filter(e => e.kind === 'agent-reminder')).toHaveLength(1);
  });

  it('clears the snooze when an agent unsnoozes or reopens, and refuses a time without an offset', async () => {
    const conversation = await open('ada');
    await snooze(conversation.id, later());
    expect((await snooze(conversation.id, null)).status).toBe(200);
    expect(await state()).toEqual({ status: 'pending', snoozedUntil: null });

    await snooze(conversation.id, later());
    await h.call('PATCH', `agent/conversations/${conversation.id}`, {
      user: 'agent',
      body: { status: 'open' },
    });
    expect(await state()).toEqual({ status: 'open', snoozedUntil: null });

    expect((await snooze(conversation.id, '2026-10-06T09:00')).status).toBe(
      400
    );
    expect(await state()).toEqual({ status: 'open', snoozedUntil: null });
  });

  it('refuses a time in the past and a snooze that contradicts the status', async () => {
    const conversation = await open('ada');
    const past = new Date(Date.now() - 60_000).toISOString();
    expect((await snooze(conversation.id, past)).status).toBe(400);
    const res = await h.call(
      'PATCH',
      `agent/conversations/${conversation.id}`,
      {
        user: 'agent',
        body: { status: 'resolved', snoozedUntil: later() },
      }
    );
    expect(res.status).toBe(400);
    expect(await state()).toEqual({ status: 'open', snoozedUntil: null });
  });

  it('snoozes a resolved conversation back into the pending queue', async () => {
    const conversation = await open('ada');
    await h.call('PATCH', `agent/conversations/${conversation.id}`, {
      user: 'agent',
      body: { status: 'resolved' },
    });
    await snooze(conversation.id, later());
    const [row] = await h.find('conversation');
    expect({ status: row?.status, resolvedAt: row?.resolvedAt }).toEqual({
      status: 'pending',
      resolvedAt: null,
    });
  });

  it('leaves a snoozed conversation out of the waiting count', async () => {
    const conversation = await open('ada');
    const waiting = async () =>
      (await h.call('GET', 'agent/unread', { user: 'agent' })).data.waiting;
    expect(await waiting()).toBe(1);
    await snooze(conversation.id, later());
    expect(await waiting()).toBe(0);
  });
});

describe('event timeline', () => {
  type Event = {
    kind: string;
    data: Record<string, unknown>;
    agentName: string | null;
  };
  const timeline = async (id: string) =>
    (
      await h.call('GET', `agent/conversations/${id}`, { user: 'agent' })
    ).data.events.map(({ kind, data, agentName }: Event) => ({
      kind,
      data,
      agentName,
    }));
  const patch = (id: string, body: Record<string, unknown>) =>
    h.call('PATCH', `agent/conversations/${id}`, { user: 'agent', body });

  beforeEach(() => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true, email: 'agent@devguard.test' });
  });

  it('records a status change and an assignment as one row per changed key, by the agent', async () => {
    const conversation = await open('ada');
    const me = await h.call('GET', 'agent/me', { user: 'agent' });
    const agentId = me.data.agent.id;
    await patch(conversation.id, { status: 'pending', assigneeId: agentId });
    await patch(conversation.id, { status: 'pending' });

    expect(await timeline(conversation.id)).toEqual([
      {
        kind: 'assigneeId',
        data: { from: null, to: agentId },
        agentName: 'agent',
      },
      {
        kind: 'status',
        data: { from: 'open', to: 'pending' },
        agentName: 'agent',
      },
    ]);
    expect(
      (
        await h.find(
          'conversation_event',
          { agentId },
          { orderBy: { createdAt: 'asc', kind: 'asc' } }
        )
      ).map(e => ({ kind: e.kind }))
    ).toEqual([{ kind: 'assigneeId' }, { kind: 'status' }]);
  });

  it('records tags and a snooze that runJobs ends without an agent', async () => {
    const conversation = await open('ada');
    await patch(conversation.id, { tags: ['billing'] });
    const until = new Date(Date.now() + 86_400_000).toISOString();
    await patch(conversation.id, { snoozedUntil: until });
    await h.update('conversation', {}, { snoozedUntil: ago(MINUTE) });
    const [due] = await h.find('conversation');
    await h.support.runJobs();

    const events = (await timeline(conversation.id)).filter(
      (e: Event) => e.kind !== 'email.sent'
    );
    expect(events).toEqual([
      {
        kind: 'tags',
        data: { from: [], to: ['billing'] },
        agentName: 'agent',
      },
      {
        kind: 'snoozedUntil',
        data: { from: null, to: until },
        agentName: 'agent',
      },
      {
        kind: 'status',
        data: { from: 'open', to: 'pending' },
        agentName: 'agent',
      },
      {
        kind: 'snoozedUntil',
        data: { from: due?.snoozedUntil?.toISOString(), to: null },
        agentName: null,
      },
      {
        kind: 'status',
        data: { from: 'pending', to: 'open' },
        agentName: null,
      },
    ]);
  });

  it('records a reopen by the customer, the suggestion, a new participant once and the emails sent', async () => {
    await h.call('GET', 'agent/me', { user: 'agent' });
    const conversation = await open('ada');
    await h.runDueJobs();
    await patch(conversation.id, { status: 'resolved' });
    await h.call('POST', `widget/conversations/${conversation.id}/messages`, {
      user: 'ada',
      body: { body: 'still broken' },
    });
    await h.runDueJobs();
    await h.support.store.updateConversation(conversation.id, {
      aiSuggestion: { type: 'bug' },
    });
    await h.call('POST', `agent/conversations/${conversation.id}/suggestion`, {
      user: 'agent',
      body: { action: 'dismiss' },
    });
    const bob = await h.support.store.createContact(
      { name: 'Bob', email: 'bob@example.test' },
      { channel: 'email', externalId: 'bob@example.test', verified: true }
    );
    for (let i = 0; i < 2; i++) {
      await h.call(
        'POST',
        `agent/conversations/${conversation.id}/participants`,
        { user: 'agent', body: { contactId: bob.id } }
      );
    }

    expect(
      (await timeline(conversation.id)).filter(
        (e: Event) => e.kind !== 'status'
      )
    ).toEqual([
      {
        kind: 'email.sent',
        data: { kind: 'agent-new', to: ['agent@devguard.test'] },
        agentName: null,
      },
      { kind: 'reopened', data: {}, agentName: null },
      {
        kind: 'email.sent',
        data: { kind: 'agent-reopened', to: ['agent@devguard.test'] },
        agentName: null,
      },
      { kind: 'suggestion.dismissed', data: {}, agentName: 'agent' },
      {
        kind: 'participant.added',
        data: { contactId: bob.id },
        agentName: 'agent',
      },
    ]);
  });

  it('records an accepted suggestion once, with the fields it changed', async () => {
    const conversation = await open('ada');
    await h.support.store.updateConversation(conversation.id, {
      aiSuggestion: { priority: 'high' },
    });
    for (let i = 0; i < 2; i++) {
      await h.call(
        'POST',
        `agent/conversations/${conversation.id}/suggestion`,
        { user: 'agent', body: { action: 'accept' } }
      );
    }
    expect(await timeline(conversation.id)).toEqual([
      {
        kind: 'priority',
        data: { from: 'normal', to: 'high' },
        agentName: 'agent',
      },
      { kind: 'suggestion.accepted', data: {}, agentName: 'agent' },
    ]);
  });

  it('records the unassignment when an assignee is removed from the team', async () => {
    h.addUser('grace', { isAgent: true, email: 'grace@devguard.test' });
    const grace = (await h.call('GET', 'agent/me', { user: 'grace' })).data
      .agent.id;
    const conversation = await open('ada');
    await patch(conversation.id, { assigneeId: grace });
    const res = await h.call('DELETE', `agent/agents/${grace}`, {
      user: 'agent',
    });
    expect(res.status).toBe(200);

    const events = await h.find(
      'conversation_event',
      { kind: 'assigneeId' },
      { orderBy: { createdAt: 'asc' } }
    );
    const conversations = await h.find('conversation', {
      id: events.map(e => e.conversationId),
    });
    expect(
      events.map(e => ({
        assigneeId: conversations.find(c => c.id === e.conversationId)
          ?.assigneeId,
        data: e.data,
        agentId: e.agentId,
      }))
    ).toEqual([
      {
        assigneeId: null,
        data: { from: null, to: grace },
        agentId: expect.any(String),
      },
      { assigneeId: null, data: { from: grace, to: null }, agentId: null },
    ]);
  });

  it('moves a participant event to the contact a merge keeps', async () => {
    const conversation = await open('ada');
    const bob = await h.support.store.createContact({ name: 'Bob' });
    const robert = await h.support.store.createContact({ name: 'Robert' });
    await h.call(
      'POST',
      `agent/conversations/${conversation.id}/participants`,
      {
        user: 'agent',
        body: { contactId: bob.id },
      }
    );
    await h.call('POST', `agent/contacts/${robert.id}/merge`, {
      user: 'agent',
      body: { sourceId: bob.id },
    });

    expect(
      (await h.find('conversation_event', { kind: 'participant.added' })).map(
        e => ({ data: e.data })
      )
    ).toEqual([{ data: { contactId: robert.id } }]);
    expect(
      (await timeline(conversation.id)).find(
        (e: Event) => e.kind === 'participant.added'
      )
    ).toMatchObject({ data: { contactId: robert.id } });
  });

  it('sends a notification once when recording it fails', async () => {
    await h.call('GET', 'agent/me', { user: 'agent' });
    await open('ada');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const record = vi
      .spyOn(h.support.store, 'recordEvents')
      .mockRejectedValue(new Error('db down'));
    try {
      await h.runDueJobs();
      await h.runDueJobs();
    } finally {
      record.mockRestore();
      error.mockRestore();
    }
    expect(h.emails.filter(e => e.kind === 'agent-new').map(e => e.to)).toEqual(
      ['agent@devguard.test']
    );
  });

  it('is deleted with its conversation by retention', async () => {
    const retained = createHarness({ retentionDays: 30 });
    try {
      const conversation = await open('ada');
      await patch(conversation.id, { status: 'resolved' });
      expect(await h.count('conversation_event')).toBe(1);
      await retained.update('conversation', {}, { resolvedAt: ago(31 * DAY) });
      await retained.support.runJobs();
      expect(await h.count('conversation_event')).toBe(0);
    } finally {
      await retained.close();
    }
  });
});

describe('inbox counts and unread', () => {
  beforeEach(() => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    h.addUser('grace', { isAgent: true });
  });

  const list = async (query = '') =>
    (await h.call('GET', `agent/conversations${query}`, { user: 'agent' }))
      .data;

  it('counts all, mine and unassigned under the status filter, whichever tab is open', async () => {
    const me = (await h.call('GET', 'agent/me', { user: 'agent' })).data.agent
      .id;
    const grace = (await h.call('GET', 'agent/me', { user: 'grace' })).data
      .agent.id;
    const [mine, theirs, , , resolved] = [
      await open('ada'),
      await open('ada'),
      await open('ada'),
      await open('ada'),
      await open('ada'),
    ];
    const patch = (id: string, body: Record<string, unknown>) =>
      h.call('PATCH', `agent/conversations/${id}`, { user: 'agent', body });
    await patch(mine.id, { assigneeId: me });
    await patch(theirs.id, { assigneeId: grace });
    await patch(resolved.id, { status: 'resolved', assigneeId: me });

    // The tabs split whatever the other filters leave, so their counts follow the status.
    expect((await list('?status=open')).counts).toEqual({
      all: 4,
      mine: 1,
      unassigned: 2,
    });
    const resolvedOnes = await list('?assignee=me&status=resolved');
    expect(resolvedOnes.conversations).toHaveLength(1);
    expect(resolvedOnes.counts).toEqual({ all: 1, mine: 1, unassigned: 0 });
    expect((await list()).counts).toEqual({ all: 5, mine: 2, unassigned: 2 });
    await patch(theirs.id, { priority: 'urgent' });
    expect((await list('?status=open&priority=high')).counts).toEqual({
      all: 1,
      mine: 0,
      unassigned: 0,
    });
  });

  it('narrows the list to a period by the date its status names: resolved, rated or any of them', async () => {
    const agent = { user: 'agent' };
    const [old, recent] = [await open('ada'), await open('ada')];
    for (const c of [old, recent])
      await h.call('PATCH', `agent/conversations/${c.id}`, {
        ...agent,
        body: { status: 'resolved' },
      });
    await h.update(
      'conversation',
      { id: old.id },
      {
        createdAt: ago(60 * DAY),
        resolvedAt: ago(40 * DAY),
      }
    );
    const ids = async (query: string) =>
      (await list(query)).conversations.map((c: { id: string }) => c.id);

    expect(await ids('?status=resolved&days=30')).toEqual([recent.id]);
    expect((await ids('?status=resolved&days=90')).sort()).toEqual(
      [old.id, recent.id].sort()
    );
    expect(await ids('?status=any&days=7')).toEqual([recent.id]);
    expect(
      (await h.call('GET', 'agent/conversations?days=5', agent)).status
    ).toBe(400);
  });

  it('marks a waiting conversation unread until an agent opens it, and again on the next customer reply', async () => {
    const conversation = await open('ada');
    const unread = async () =>
      (await list()).conversations.find(
        (c: { id: string }) => c.id === conversation.id
      ).unread;

    expect(await unread()).toBe(true);
    await h.call('GET', `agent/conversations/${conversation.id}`, {
      user: 'grace',
    });
    expect(await unread()).toBe(false);

    await h.call('POST', `widget/conversations/${conversation.id}/messages`, {
      user: 'ada',
      body: { body: 'any news?' },
    });
    expect(await unread()).toBe(true);

    await h.call('GET', `agent/conversations/${conversation.id}`, {
      user: 'agent',
    });
    expect(await unread()).toBe(false);

    await h.call('POST', `agent/conversations/${conversation.id}/messages`, {
      user: 'agent',
      body: { body: 'on it' },
    });
    expect(await unread()).toBe(false);
  });
});

describe('agent presence', () => {
  it('shows agents who have a conversation open to each other, until they go quiet', async () => {
    h.addUser('ada');
    h.addUser('grace', { isAgent: true });
    h.addUser('linus', { isAgent: true });
    const conversation = await open('ada');
    const detail = async (user: string) =>
      (
        await h.call('GET', `agent/conversations/${conversation.id}`, { user })
      ).data.viewers.map((v: { name: string }) => v.name);
    const listed = async (user: string) =>
      (await h.call('GET', 'agent/conversations', { user })).data.conversations
        .find((c: { id: string }) => c.id === conversation.id)
        .viewers.map((v: { name: string }) => v.name);

    expect(await detail('grace')).toEqual([]);
    expect(await detail('linus')).toEqual(['grace']);
    expect(await detail('grace')).toEqual(['linus']);
    expect(await listed('grace')).toEqual(['linus']);
    expect(await listed('linus')).toEqual(['grace']);

    await h.update(
      'agent',
      { externalUserId: 'user-linus' },
      { viewingAt: ago(20_000) }
    );
    expect(await detail('grace')).toEqual([]);
    expect(await listed('grace')).toEqual([]);

    const widget = await h.call(
      'GET',
      `widget/conversations/${conversation.id}`,
      { user: 'ada' }
    );
    expect(JSON.stringify(widget.data)).not.toContain('grace');
  });

  it('names a nameless viewer by email and leaves out a removed one', async () => {
    h.addUser('ada');
    h.addUser('grace', { isAgent: true });
    h.addUser('linus', { isAgent: true });
    h.addUser('margaret', { isAgent: true });
    const conversation = await open('ada');
    for (const user of ['linus', 'margaret']) {
      await h.call('GET', `agent/conversations/${conversation.id}`, { user });
    }
    const linus = await h.findOne('agent', { externalUserId: 'user-linus' });
    await h.update('agent', { externalUserId: 'user-linus' }, { name: null });
    await h.update(
      'agent',
      { externalUserId: 'user-margaret' },
      { deactivatedAt: new Date() }
    );

    const res = await h.call('GET', `agent/conversations/${conversation.id}`, {
      user: 'grace',
    });
    expect(res.data.viewers.map((v: { name: string }) => v.name)).toEqual([
      linus?.email,
    ]);
  });

  it('keeps an agent on the conversation they opened when other requests touch them', async () => {
    h.addUser('ada');
    h.addUser('grace', { isAgent: true });
    h.addUser('linus', { isAgent: true });
    const conversation = await open('ada');
    await h.call('GET', `agent/conversations/${conversation.id}`, {
      user: 'linus',
    });
    await h.call('GET', 'agent/me', { user: 'linus' });

    const res = await h.call('GET', `agent/conversations/${conversation.id}`, {
      user: 'grace',
    });
    expect(res.data.viewers.map((v: { name: string }) => v.name)).toEqual([
      'linus',
    ]);
  });
});
