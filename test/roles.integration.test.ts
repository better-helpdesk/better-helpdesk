import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createHarness } from './harness';

const h = createHarness();

beforeEach(() => h.reset());
afterAll(() => h.close());

async function open(user: string) {
  const res = await h.call('POST', 'widget/conversations', {
    user,
    body: { inbox: 'support', type: 'question', body: 'Where is the export?' },
  });
  expect(res.status).toBe(201);
  return res.data.conversation as { id: string; reference: string };
}

describe('roles', () => {
  it('lets a viewer read and refuses every change but their own away time', async () => {
    h.addUser('ada');
    h.addUser('eve', { isAgent: true, role: 'viewer' });
    const { id } = await open('ada');
    expect(
      (await h.call('GET', 'agent/conversations', { user: 'eve' })).status
    ).toBe(200);
    expect(
      (await h.call('GET', `agent/conversations/${id}`, { user: 'eve' })).status
    ).toBe(200);
    const me = await h.call('GET', 'agent/me', { user: 'eve' });
    expect(me.data.agent.role).toBe('viewer');
    expect(
      (
        await h.call('PATCH', `agent/conversations/${id}`, {
          user: 'eve',
          body: { status: 'resolved' },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await h.call('POST', `agent/conversations/${id}/messages`, {
          user: 'eve',
          body: { body: 'hi' },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await h.call('PATCH', 'agent/me', {
          user: 'eve',
          body: { awayUntil: null },
        })
      ).status
    ).toBe(200);
    expect(await h.findOne('conversation', { id })).toMatchObject({
      status: 'open',
    });
  });

  it('keeps settings and the team open to every agent until a supervisor exists', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('boss', { isAgent: true, role: 'supervisor' });
    const save = (user: string) =>
      h.call('PUT', 'agent/settings', {
        user,
        body: { confirmation: { en: 'Thanks' } },
      });
    expect((await save('agent')).status).toBe(200);
    await h.call('GET', 'agent/me', { user: 'boss' });
    expect((await save('agent')).status).toBe(403);
    expect((await save('boss')).status).toBe(200);
    const agent = await h.findOne('agent', { name: 'agent' });
    expect(
      (await h.call('DELETE', `agent/agents/${agent?.id}`, { user: 'agent' }))
        .status
    ).toBe(403);
    expect(await h.findOne('agent', { name: 'boss' })).toMatchObject({
      role: 'supervisor',
    });
  });

  it("leaves the widget's notice to a supervisor once there is one, and never to a viewer", async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('eve', { isAgent: true, role: 'viewer' });
    h.addUser('boss', { isAgent: true, role: 'supervisor' });
    const save = async (user: string) => {
      const notice = { enabled: true, until: null, inboxes: [], text: {} };
      const { status } = await h.call('PUT', 'agent/settings', {
        user,
        body: { notice: { ...notice, title: { en: `By ${user}` } } },
      });
      const session = await h.call('GET', 'widget/session?inbox=support');
      return [status, session.data.notice?.title];
    };
    expect(await save('eve')).toEqual([403, undefined]);
    expect(await save('agent')).toEqual([200, 'By agent']);
    await h.call('GET', 'agent/me', { user: 'boss' });
    expect(await save('boss')).toEqual([200, 'By boss']);
    expect(await save('agent')).toEqual([403, 'By boss']);
    expect(await save('eve')).toEqual([403, 'By boss']);
  });

  it('lets a viewer keep views of their own and leaves the team’s alone', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('eve', { isAgent: true, role: 'viewer' });
    const save = (user: string, shared: boolean) =>
      h.call('POST', 'agent/views', {
        user,
        body: { name: 'Open', query: 'status=open', shared },
      });
    const { view: team } = (await save('agent', true)).data;
    const { view: own } = (await save('eve', false)).data;
    expect((await save('eve', true)).status).toBe(403);
    for (const [id, status] of [
      [team.id, 403],
      [own.id, 200],
    ]) {
      const path = `agent/views/${id}`;
      const renamed = await h.call('PATCH', path, {
        user: 'eve',
        body: { name: 'Mine' },
      });
      expect(renamed.status).toBe(status);
      expect((await h.call('DELETE', path, { user: 'eve' })).status).toBe(
        status
      );
    }
    const left = await h.call('GET', 'agent/views', { user: 'agent' });
    expect(left.data.views).toEqual([
      expect.objectContaining({ id: team.id, name: 'Open' }),
    ]);
  });
});

describe('the audit log', () => {
  it('records every change an agent makes, with the fields and the target, never the values', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const { id } = await open('ada');
    await h.call('GET', 'agent/conversations', { user: 'agent' });
    await h.call('PATCH', `agent/conversations/${id}`, {
      user: 'agent',
      body: { status: 'pending', tags: ['secret-customer'] },
    });
    await h.call('POST', `agent/conversations/${id}/messages`, {
      user: 'agent',
      body: { body: 'Confidential reply', internal: false },
    });
    const refused = await h.call('PATCH', `agent/conversations/${id}`, {
      user: 'agent',
      body: { priority: 'nope' },
    });
    expect(refused.status).toBe(400);
    const rows = await h.find(
      'audit_log',
      {},
      { orderBy: { createdAt: 'asc' } }
    );
    const agent = await h.findOne('agent', { name: 'agent' });
    expect(rows).toMatchObject([
      {
        agentId: agent?.id,
        action: 'PATCH conversations/:id',
        target: id,
        data: { fields: ['status', 'tags'] },
      },
      {
        agentId: agent?.id,
        action: 'POST conversations/:id/messages',
        target: id,
        data: { fields: ['body', 'internal'] },
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain('Confidential');
    const listed = await h.call('GET', 'agent/audit', { user: 'agent' });
    expect(listed.data.entries).toMatchObject([
      { action: 'POST conversations/:id/messages', agentName: 'agent' },
      { action: 'PATCH conversations/:id' },
    ]);
  });

  it('names what each entry changed, leaves out typing and pages back', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const { id, reference } = await open('ada');
    await h.call('POST', `agent/conversations/${id}/typing`, {
      user: 'agent',
      body: {},
    });
    await h.call('PATCH', `agent/conversations/${id}`, {
      user: 'agent',
      body: { subject: 'Export missing' },
    });
    expect(await h.find('audit_log', {})).toMatchObject([
      { action: 'PATCH conversations/:id' },
    ]);

    const listed = await h.call('GET', 'agent/audit', { user: 'agent' });
    expect(listed.data.entries).toMatchObject([
      {
        action: 'PATCH conversations/:id',
        target: id,
        targetName: 'Export missing',
        targetReference: reference,
      },
    ]);
    const [entry] = listed.data.entries;
    const older = await h.call(
      'GET',
      `agent/audit?before=${encodeURIComponent(entry.createdAt)}`,
      { user: 'agent' }
    );
    expect(older.data.entries).toEqual([]);
  });

  it('pages through entries that share a time without skipping or repeating one', async () => {
    h.addUser('ada');
    h.addUser('agent', { isAgent: true });
    const { id } = await open('ada');
    for (const status of ['pending', 'open', 'pending']) {
      await h.call('PATCH', `agent/conversations/${id}`, {
        user: 'agent',
        body: { status },
      });
    }
    const same = new Date('2026-10-30T12:00:00.000Z');
    await h.update('audit_log', {}, { createdAt: same });
    const page = async (query: string) =>
      (await h.call('GET', `agent/audit?${query}`, { user: 'agent' })).data
        .entries as { id: string; createdAt: string }[];

    const first = await page('limit=2');
    const last = first.at(-1);
    const second = await page(
      new URLSearchParams({
        limit: '2',
        before: last?.createdAt ?? '',
        beforeId: last?.id ?? '',
      }).toString()
    );
    const ids = [...first, ...second].map(e => e.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
  });

  it('is a supervisor’s once there is one', async () => {
    h.addUser('agent', { isAgent: true });
    h.addUser('boss', { isAgent: true, role: 'supervisor' });
    await h.call('GET', 'agent/me', { user: 'boss' });
    expect((await h.call('GET', 'agent/audit', { user: 'agent' })).status).toBe(
      403
    );
    expect((await h.call('GET', 'agent/audit', { user: 'boss' })).status).toBe(
      200
    );
    expect(
      (await h.call('GET', 'agent/me', { user: 'agent' })).data.auditLog
    ).toBe(false);
    expect(
      (await h.call('GET', 'agent/me', { user: 'boss' })).data.auditLog
    ).toBe(true);
  });
});

describe('health', () => {
  it('answers while the database does', async () => {
    const res = await h.call('GET', 'health');
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ ok: true });
  });
});
