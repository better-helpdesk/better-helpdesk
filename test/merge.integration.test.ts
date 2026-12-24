import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createHarness, DAY } from './harness';

const h = createHarness();

beforeEach(() => h.reset());
afterAll(() => h.close());

async function open(user: string, body: string, subject = 'Export') {
  const res = await h.call('POST', 'widget/conversations', {
    user,
    body: { inbox: 'support', type: 'question', subject, body },
  });
  expect(res.status).toBe(201);
  return res.data.conversation as { id: string; reference: string };
}

const merge = (sourceId: string, targetId: string) =>
  h.call('POST', `agent/conversations/${sourceId}/merge`, {
    user: 'agent',
    body: { targetId },
  });

describe('merging conversations', () => {
  beforeEach(() => {
    h.addUser('carol', { email: 'carol@example.test' });
    h.addUser('dan', { email: 'dan@example.test' });
    h.addUser('agent', { isAgent: true });
  });

  it('moves messages, attachments and the customer onto the target and resolves the source', async () => {
    const source = await open('carol', 'From the widget');
    const target = await open('dan', 'By email');
    const message = await h.findOne('message', { conversationId: source.id });
    await h.insert('attachment', {
      conversationId: source.id,
      messageId: message?.id,
      key: 'k',
      filename: 'log.txt',
      contentType: 'text/plain',
      size: 3,
      uploaded: true,
    });

    expect((await merge(source.id, target.id)).status).toBe(200);

    expect(
      (
        await h.find(
          'message',
          { conversationId: target.id },
          { orderBy: { createdAt: 'asc' } }
        )
      ).map(r => ({ body: r.body }))
    ).toEqual([{ body: 'From the widget' }, { body: 'By email' }]);
    expect(
      (await h.find('attachment')).map(r => ({
        conversationId: r.conversationId,
      }))
    ).toEqual([{ conversationId: target.id }]);
    const merged = await h.findOne('conversation', { id: source.id });
    expect({
      status: merged?.status,
      mergedIntoId: merged?.mergedIntoId,
      resolved: merged?.resolvedAt != null,
    }).toEqual({
      status: 'resolved',
      mergedIntoId: target.id,
      resolved: true,
    });
    expect(
      (
        await h.find('conversation_event', {}, { orderBy: { kind: 'asc' } })
      ).map(r => ({
        conversationId: r.conversationId,
        kind: r.kind,
        reference: r.data.reference,
      }))
    ).toEqual([
      {
        conversationId: target.id,
        kind: 'merged.from',
        reference: source.reference,
      },
      {
        conversationId: source.id,
        kind: 'merged.into',
        reference: target.reference,
      },
    ]);

    const seen = await h.call('GET', `widget/conversations/${target.id}`, {
      user: 'carol',
    });
    expect(seen.status).toBe(200);
  });

  it('threads a reply to the source plus address into the target', async () => {
    const source = await open('carol', 'First');
    const target = await open('carol', 'Second');
    await merge(source.id, target.id);

    await h.support.handleInbound({
      messageId: '<reply@mail.test>',
      from: { address: 'carol@example.test', name: 'Carol' },
      to: [`support+${source.reference}@devguard.test`],
      subject: 'Re: Export',
      text: 'Any news?',
      references: [],
      verified: true,
      automated: false,
      attachments: [],
    });

    expect(
      (await h.find('message', { body: 'Any news?' })).map(r => ({
        conversationId: r.conversationId,
      }))
    ).toEqual([{ conversationId: target.id }]);
  });

  it("keeps the source's participants on the target, in the widget and by email", async () => {
    h.addUser('erin', { email: 'erin@example.test' });
    await open('erin', 'Her own');
    const erin = await h.findOne('contact', { email: 'erin@example.test' });
    const source = await open('carol', 'First');
    const target = await open('dan', 'Second');
    await h.call('POST', `agent/conversations/${source.id}/participants`, {
      user: 'agent',
      body: { contactId: erin?.id },
    });
    await merge(source.id, target.id);

    expect(
      (
        await h.call('GET', `widget/conversations/${target.id}`, {
          user: 'erin',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await h.call('POST', `widget/conversations/${target.id}/messages`, {
          user: 'erin',
          body: { body: 'From the widget' },
        })
      ).status
    ).toBe(201);
    await h.support.handleInbound({
      messageId: '<erin@mail.test>',
      from: { address: 'erin@example.test', name: 'Erin' },
      to: [`support+${source.reference}@devguard.test`],
      subject: 'Re: Export',
      text: 'By email',
      references: [],
      verified: true,
      automated: false,
      attachments: [],
    });

    expect(
      (
        await h.find(
          'message',
          { contactId: erin?.id },
          { orderBy: { createdAt: 'asc' } }
        )
      ).map(r => ({ body: r.body, conversationId: r.conversationId }))
    ).toEqual([
      { body: 'Her own', conversationId: expect.any(String) },
      { body: 'From the widget', conversationId: target.id },
      { body: 'By email', conversationId: target.id },
    ]);
  });

  it('follows a chain of merges for a reply to the first source', async () => {
    const first = await open('carol', 'First');
    const second = await open('carol', 'Second');
    const third = await open('carol', 'Third');
    await merge(first.id, second.id);
    await merge(second.id, third.id);

    await h.support.handleInbound({
      messageId: '<chain@mail.test>',
      from: { address: 'carol@example.test', name: 'Carol' },
      to: [`support+${first.reference}@devguard.test`],
      subject: 'Re: Export',
      text: 'Still there?',
      references: [],
      verified: true,
      automated: false,
      attachments: [],
    });

    expect(
      (await h.find('message', { body: 'Still there?' })).map(r => ({
        conversationId: r.conversationId,
      }))
    ).toEqual([{ conversationId: third.id }]);
  });

  it('refuses a widget reply to a merged-away conversation and leaves it resolved', async () => {
    const source = await open('carol', 'First');
    const target = await open('carol', 'Second');
    await merge(source.id, target.id);

    const res = await h.call(
      'POST',
      `widget/conversations/${source.id}/messages`,
      { user: 'carol', body: { body: 'Late reply' } }
    );

    expect(res.status).toBe(409);
    expect(await h.count('message', { body: 'Late reply' })).toBe(0);
    expect(
      (await h.find('conversation', { id: source.id })).map(r => ({
        status: r.status,
      }))
    ).toEqual([{ status: 'resolved' }]);
  });

  it('keeps an unanswered customer message in the queue when the target was resolved', async () => {
    const source = await open('carol', 'Still broken');
    const target = await open('carol', 'Export');
    await h.call('PATCH', `agent/conversations/${target.id}`, {
      user: 'agent',
      body: { status: 'resolved' },
    });

    expect((await merge(source.id, target.id)).status).toBe(200);

    const row = await h.findOne('conversation', { id: target.id });
    expect({
      status: row?.status,
      resolvedAt: row?.resolvedAt,
      waiting: row?.waitingSince != null,
    }).toEqual({ status: 'open', resolvedAt: null, waiting: true });
  });

  it('asks for no rating on a merged conversation', async () => {
    const source = await open('carol', 'Twice');
    const target = await open('carol', 'Once');
    expect((await merge(source.id, target.id)).status).toBe(200);

    const view = await h.call('GET', `widget/conversations/${source.id}`, {
      user: 'carol',
    });
    expect(view.data.conversation).toMatchObject({
      status: 'resolved',
      merged: true,
    });
    const rated = await h.call(
      'POST',
      `widget/conversations/${source.id}/rating`,
      { user: 'carol', body: { rating: 'bad' } }
    );
    expect(rated.status).toBe(409);
    const row = await h.findOne('conversation', { id: source.id });
    expect({ status: row?.status, rating: row?.rating }).toEqual({
      status: 'resolved',
      rating: null,
    });
  });

  it('refuses a merge into itself, into an unknown conversation, and from or into a merged one', async () => {
    const a = await open('carol', 'A');
    const b = await open('carol', 'B');
    const c = await open('carol', 'C');

    expect((await merge(a.id, a.id)).status).toBe(400);
    expect(
      (await merge(a.id, '00000000-0000-4000-8000-000000000000')).status
    ).toBe(400);
    expect((await merge(a.id, b.id)).status).toBe(200);
    expect((await merge(a.id, c.id)).status).toBe(409);
    expect((await merge(c.id, a.id)).status).toBe(409);
    expect(await h.count('message', { conversationId: c.id })).toBe(1);
  });

  it('opens a snoozed target when the source has someone waiting', async () => {
    const source = await open('carol', 'Help, it is down');
    const target = await open('dan', 'Later');
    await h.call('PATCH', `agent/conversations/${target.id}`, {
      user: 'agent',
      body: { snoozedUntil: new Date(Date.now() + 14 * DAY).toISOString() },
    });
    await h.update('conversation', { id: target.id }, { waitingSince: null });
    expect((await merge(source.id, target.id)).status).toBe(200);
    const row = await h.findOne('conversation', { id: target.id });
    expect(row).toMatchObject({
      status: 'open',
      snoozedUntil: null,
      slaPausedAt: null,
    });
    expect(row?.waitingSince).toBeInstanceOf(Date);
  });

  it('leaves a snoozed target asleep when nobody waits in the source', async () => {
    const source = await open('carol', 'Thanks');
    const target = await open('dan', 'Later');
    const until = new Date(Date.now() + 14 * DAY);
    await h.call('PATCH', `agent/conversations/${target.id}`, {
      user: 'agent',
      body: { snoozedUntil: until.toISOString() },
    });
    await h.call('POST', `agent/conversations/${source.id}/messages`, {
      user: 'agent',
      body: { body: 'You are welcome' },
    });
    await merge(source.id, target.id);
    expect(await h.findOne('conversation', { id: target.id })).toMatchObject({
      status: 'pending',
      snoozedUntil: until,
    });
  });

  it('mails a reply sent before the merge to the customer it answered', async () => {
    const source = await open('carol', 'Mine');
    const target = await open('dan', 'His', 'Something private');
    await h.call('POST', `agent/conversations/${source.id}/messages`, {
      user: 'agent',
      body: { body: 'Hi Carol' },
    });
    await merge(source.id, target.id);
    await h.runDueJobs();
    expect(h.emails.filter(e => e.kind === 'customer-reply')).toEqual([
      expect.objectContaining({
        to: 'carol@example.test',
        subject: 'Export',
        reference: source.reference,
      }),
    ]);
  });

  it('takes no message and no change on the side that was merged away', async () => {
    const source = await open('carol', 'Mine');
    const target = await open('dan', 'His');
    await merge(source.id, target.id);
    const late = await h.call(
      'POST',
      `agent/conversations/${source.id}/messages`,
      { user: 'agent', body: { body: 'late' } }
    );
    const reopened = await h.call('PATCH', `agent/conversations/${source.id}`, {
      user: 'agent',
      body: { status: 'open' },
    });
    const bulk = await h.call('POST', 'agent/conversations/bulk', {
      user: 'agent',
      body: { ids: [source.id], status: 'open' },
    });
    expect([late.status, reopened.status, bulk.status]).toEqual([
      409, 409, 200,
    ]);
    expect(await h.count('message', { body: 'late' })).toBe(0);
    expect(await h.findOne('conversation', { id: source.id })).toMatchObject({
      status: 'resolved',
      mergedIntoId: target.id,
    });
  });
});
