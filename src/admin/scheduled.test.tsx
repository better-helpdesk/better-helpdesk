// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HelpdeskAdmin } from './index';
import type { Person } from './people';
import { formatDelivery } from './snooze';
import { setQueueOn } from './ui';

const NOW = new Date(2026, 9, 20, 10, 0);
const at = (minutes: number) =>
  new Date(NOW.getTime() + minutes * 60_000).toISOString();
const clockTime = (minutes: number) => formatDelivery(at(minutes), 'en');

type Message = {
  id: string;
  authorType: 'contact' | 'agent' | 'system';
  automation?: string;
  agentId?: string;
  body: string;
  internal: boolean;
  createdAt: string;
  deliverAt: string | null;
  timeChosen?: true | null;
  agentName: string | null;
  contactName: string | null;
};
const asked = (id: string, body: string, minutes: number): Message => ({
  id,
  authorType: 'contact',
  body,
  internal: false,
  createdAt: at(minutes),
  deliverAt: null,
  agentName: null,
  contactName: 'Ada',
});
const held = (
  id: string,
  body: string,
  minutes: number,
  agentId = 'a1'
): Message => ({
  id,
  authorType: 'agent',
  agentId,
  body,
  internal: true,
  createdAt: at(-5),
  deliverAt: at(minutes),
  agentName: agentId === 'a1' ? 'Grace' : 'Joan',
  contactName: null,
});
const person = (id: string, name: string, patch: Partial<Person> = {}) => ({
  id,
  name,
  email: `${name.toLowerCase()}@example.test`,
  main: false,
  unconfirmed: false,
  locked: false,
  removedAt: null,
  mailed: false,
  contactIds: [id],
  ...patch,
});

/** What the server holds; the fake below answers from it and changes it. */
let server: {
  me: Record<string, unknown>;
  minimum: boolean;
  conversation: Record<string, unknown> & {
    status: string;
    heldStatus: string | null;
    heldUntil: string | null;
  };
  messages: Message[];
  people: Person[];
  contacts: { id: string; name: string; email: string; unconfirmed?: true }[];
  others: Record<string, unknown>[];
  /** Why a merge is refused. */
  refusal: string;
  /** Whose removal fails. */
  refuses: string | null;
};

let minimumAt = at(30);
let written = 0;
/** Holds back the answer to every change, which the server has made by then. */
let gate: Promise<void> | undefined;
/** The conversation cannot be loaded again; changes to it still work. */
let down = false;

const release = (through = '9') => {
  for (const m of server.messages) {
    if (m.deliverAt && m.deliverAt <= through)
      Object.assign(m, {
        deliverAt: null,
        internal: false,
        createdAt: new Date().toISOString(),
      });
  }
  settle();
};
const settle = () => {
  const last = server.messages.filter(m => m.deliverAt).at(-1);
  const c = server.conversation;
  c.heldUntil =
    server.messages.flatMap(m => m.deliverAt ?? []).sort()[0] ?? null;
  if (!last && c.heldStatus) Object.assign(c, { status: c.heldStatus });
  c.heldStatus = last ? (c.heldStatus ?? 'pending') : null;
};

const row = () => ({
  ...server.conversation,
  nextReplyAt: server.minimum ? minimumAt : null,
});
function answer(method: string, path: string, body: Record<string, unknown>) {
  const [, id] = /messages\/(\w+)/.exec(path) ?? [];
  const message = server.messages.find(m => m.id === id);
  if (path.startsWith('conversations/bulk'))
    return {
      ok: true,
      held: (body.ids as string[]).filter(i => i === 'c1'),
    };
  if (path.startsWith('conversations/c1/messages')) {
    if (method === 'POST' && !id) {
      const chosen = body.deliverAt as string | undefined;
      const later = !body.internal && (server.minimum || Boolean(chosen));
      const sent: Message = {
        ...held(`new${++written}`, String(body.body), 30),
        createdAt: new Date().toISOString(),
        internal: Boolean(body.internal) || later,
        ...(!later && { deliverAt: null }),
        ...(chosen && { deliverAt: chosen, timeChosen: true }),
      };
      server.messages.push(sent);
      settle();
      return { id: sent.id, deliverAt: sent.deliverAt };
    }
    if (!message?.deliverAt) return 409;
    if (method === 'PATCH' && body.deliverAt) {
      Object.assign(message, { deliverAt: body.deliverAt, timeChosen: true });
      settle();
      return { ok: true, deliverAt: body.deliverAt };
    }
    if (method === 'PATCH') message.body = String(body.body);
    else if (method === 'DELETE') {
      server.messages = server.messages.filter(m => m !== message);
      settle();
    } else release(message.deliverAt);
    return { ok: true };
  }
  if (path.startsWith('conversations/c1/participants')) {
    const contactId = /participants\/(\w+)/.exec(path)?.[1] ?? body.contactId;
    if (contactId === 'refused') return 'removed';
    if (contactId === server.refuses) return 500;
    const known = server.people.find(p => p.id === contactId);
    if (method === 'DELETE' && known) known.removedAt = at(0);
    else if (known) Object.assign(known, { removedAt: null, locked: false });
    else {
      const contact = server.contacts.find(c => c.id === contactId);
      server.people.push({
        ...person('new', 'New', { name: null, email: String(body.email) }),
        ...contact,
      });
    }
    return { ok: true };
  }
  if (path.startsWith('conversations/c1/merge')) {
    if (server.refusal === 'changed') {
      Object.assign(server.people[0] ?? {}, { email: 'new@example.test' });
    }
    return { refused: server.refusal };
  }
  if (/^conversations\/c[12]/.test(path)) {
    if (method === 'PATCH') {
      const field = server.conversation.heldUntil ? 'heldStatus' : 'status';
      if (body.status) server.conversation[field] = String(body.status);
    }
    return {
      conversation: row(),
      contact: { id: 'p1', name: 'Ada', email: 'ada@example.test' },
      company: server.conversation.companyId
        ? { id: 'k1', name: 'Acme' }
        : null,
      suggestedCompany: null,
      customerContext: {},
      people: path.startsWith('conversations/c2')
        ? [person('p7', 'Dan', { main: true })]
        : server.people,
      viewers: [],
      messages: server.messages,
      attachments: [],
      events: [],
    };
  }
  if (path.startsWith('conversations/?'))
    return {
      conversations: path.includes('status=scheduled')
        ? server.conversation.heldUntil
          ? [row()]
          : []
        : [row(), ...server.others],
    };
  if (path.startsWith('contacts')) {
    const q = decodeURIComponent(path.split('q=')[1] ?? '').toLowerCase();
    return {
      contacts: server.contacts.filter(c =>
        `${c.name} ${c.email}`.toLowerCase().includes(q)
      ),
    };
  }
  return {
    me: server.me,
    agents: { agents: [] },
    canned: { replies: [] },
    tags: { tags: [] },
    views: {
      views: [],
      counts: {
        all: 1,
        mine: 0,
        unassigned: 1,
        high: 0,
        snoozed: 0,
        scheduled: server.conversation.heldUntil ? 1 : 0,
        inboxes: {},
      },
    },
    notifications: { unread: 0, notifications: [] },
  }[path.split(/[/?]/)[0] ?? ''];
}

const { showModal, close } = HTMLDialogElement.prototype;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  minimumAt = at(30);
  written = 0;
  gate = undefined;
  down = false;
  server = {
    me: {
      agent: { id: 'a1', name: 'Grace', role: 'agent' },
      referencePrefix: 'DG',
      types: ['question'],
      statuses: ['open', 'pending', 'resolved'],
      priorities: ['low', 'normal', 'high', 'urgent'],
      defaultPriority: 'normal',
      priorityLabels: {},
      tiers: [],
      channels: ['widget'],
      sla: true,
      minResponse: true,
      email: true,
      invitingInboxes: ['support'],
      ratingScale: 2,
      inboxes: ['support'],
      inboxNames: {},
      inboxHours: {},
      segments: {},
      customFields: {},
      ai: false,
      aiFeatures: {},
      auditLog: false,
      features: { canned: true, deals: false },
    },
    minimum: true,
    conversation: {
      id: 'c1',
      reference: 'DG-1000',
      subject: 'Export',
      type: 'question',
      status: 'open',
      heldStatus: null,
      heldUntil: null,
      priority: 'normal',
      inbox: 'support',
      waitingSince: at(-30),
      lastMessageAt: at(-30),
      assigneeId: null,
      companyId: null,
      tags: [],
      contact: { id: 'p1', name: 'Ada', email: 'ada@example.test' },
      context: {},
      aiSuggestion: null,
      slaPausedAt: null,
    },
    messages: [asked('m1', 'How do I export?', -30)],
    people: [person('p1', 'Ada', { main: true, mailed: true })],
    contacts: [],
    others: [],
    refusal: 'held',
    refuses: null,
  };
  sessionStorage.clear();
  window.history.replaceState(null, '', '/support/conversations/c1/');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      if (down && (init.method ?? 'GET') === 'GET') {
        return Response.json({ error: 'Down' }, { status: 500 });
      }
      const result = answer(
        init.method ?? 'GET',
        String(input).replace(/^.*agent\//, ''),
        JSON.parse(String(init.body ?? '{}'))
      );
      if (init.method && init.method !== 'GET') await gate;
      const code =
        result === 'removed'
          ? result
          : typeof result === 'object' && 'refused' in result && result.refused;
      if (code) return Response.json({ error: 'No', code }, { status: 409 });
      return typeof result === 'number'
        ? new Response(JSON.stringify({ error: 'No', code: 'held' }), {
            status: result,
          })
        : new Response(JSON.stringify(result ?? {}));
    })
  );
});
afterEach(() => {
  cleanup();
  setQueueOn(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Object.assign(HTMLDialogElement.prototype, { showModal, close });
});

const show = async () => {
  render(<HelpdeskAdmin basePath="/support" locale="en" />);
  await screen.findByText('How do I export?');
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const type = (label: string, html: string) => {
  const box = screen.getByRole('textbox', { name: label });
  box.innerHTML = html;
  fireEvent.input(box);
  return box;
};
const article = (text: string) =>
  screen.getByText(text).closest('article') as HTMLElement;
const said = (text: string | RegExp) =>
  waitFor(() =>
    expect(
      screen
        .getAllByRole('status')
        .map(el => el.textContent)
        .join('\n')
    ).toMatch(text)
  );

describe('writing a reply that will be held', () => {
  it('says when it arrives before it is sent, and calls it scheduled afterwards', async () => {
    await show();
    await said(`Will be scheduled for ${clockTime(30)}`);
    type('Reply', 'Under Settings.');
    click('Send later');
    await said(`Reply scheduled for ${clockTime(30)}`);
    const sent = article('Under Settings.');
    expect(
      within(sent).getByText(`Scheduled for ${clockTime(30)}`)
    ).toBeTruthy();
    expect(sent.textContent).toContain('in 30 minutes');
    expect(sent.textContent).not.toContain('Internal note');
    await said('right after the reply above');
  });

  it('promises nothing of the kind for a note, or once the wait is over', async () => {
    await show();
    await said('Will be scheduled');
    click('Internal note');
    expect(button('Send')).toBeTruthy();
    expect(screen.queryByText(/Will be scheduled/)).toBeNull();
    click('Reply');
    server.minimum = false;
    await act(() => vi.advanceTimersByTimeAsync(31 * 60_000));
    await waitFor(() => expect(button('Send')).toBeTruthy());
    expect(screen.queryByText(/Will be scheduled/)).toBeNull();
  });

  it('still says so when the queue has moved on to the next conversation', async () => {
    setQueueOn(true);
    server.others = [
      { ...server.conversation, id: 'c2', reference: 'DG-1001' },
    ];
    await show();
    type('Reply', 'Under Settings.');
    click('Send later');
    await waitFor(() =>
      expect(window.location.pathname).toBe('/support/conversations/c2/')
    );
    await said(`Reply scheduled for ${clockTime(30)}`);
  });

  it('resolves only when the reply arrives, and shows that status meanwhile', async () => {
    server.messages.push(held('m2', 'Under Settings.', 30));
    settle();
    await show();
    click('Resolve');
    await said('Will be resolved when the scheduled reply is sent');
    const properties = screen.getByRole('group', { name: 'Properties' });
    const status = within(properties).getByRole<HTMLSelectElement>('combobox', {
      name: 'Status',
    });
    await waitFor(() => expect(status.value).toBe('resolved'));
    expect(
      screen.getByText('Applies when the scheduled reply is sent.')
    ).toBeTruthy();
    expect(button('Reopen')).toBeTruthy();
  });
});

describe('scheduling a reply for a chosen time', () => {
  const tomorrow = new Date(2026, 9, 21, 9, 0).toISOString();
  const thursday = new Date(2026, 9, 22, 14, 30).toISOString();
  const day = (date: string) => formatDelivery(date, 'en');
  const dialog = () => screen.getByRole('dialog');
  const when = () => screen.getByLabelText<HTMLInputElement>('Date and time');
  // jsdom has no popover: the menu is opened the way a browser does on its button, by hand.
  const openMenu = () => {
    const options = button('Send options');
    const pop = document.getElementById(
      options.getAttribute('popovertarget') as string
    ) as HTMLElement;
    pop.style.display = 'grid';
    fireEvent(pop, Object.assign(new Event('toggle'), { newState: 'open' }));
  };
  const schedule = () => {
    openMenu();
    click('Schedule send…');
  };
  const posted = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          init?.method === 'POST' && /messages\/?$/.test(`${url}`)
      )
      .map(([, init]) => JSON.parse(String(init?.body)));
  beforeEach(() => {
    server.minimum = false;
    server.me.minResponse = false;
  });

  it('takes one of three times with a click, from the menu beside Send', async () => {
    await show();
    openMenu();
    expect((button('Schedule send…') as HTMLButtonElement).disabled).toBe(true);
    type('Reply', 'Good morning.');
    schedule();
    expect(
      within(dialog())
        .getAllByRole('button')
        .map(b => b.textContent)
    ).toEqual([
      expect.stringMatching(/^Later today.*18:00/),
      expect.stringMatching(/^Tomorrow.*09:00/),
      expect.stringMatching(/^Next Monday.*09:00/),
      'Cancel',
      'Schedule',
    ]);
    fireEvent.click(within(dialog()).getByRole('button', { name: /Tomorrow/ }));
    await said(`Reply scheduled for ${day(tomorrow)}`);
    expect(posted()).toEqual([
      { body: 'Good morning.', internal: false, deliverAt: tomorrow },
    ]);
    expect(
      within(article('Good morning.')).getByText(
        `Scheduled for ${day(tomorrow)}`
      )
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(article('Good morning.').textContent).toContain('in 23 hours');
    // The next one goes out at once, and the button does not say otherwise.
    expect(button('Send')).toBeTruthy();
    expect(screen.queryByText(/Will be scheduled/)).toBeNull();
  });

  it('takes any other date and time, in the zone it names', async () => {
    await show();
    type('Reply', 'On Thursday then.');
    schedule();
    expect(dialog().textContent).toContain(
      `Your time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`
    );
    fireEvent.change(when(), { target: { value: '2026-10-22T14:30' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Schedule' }));
    await said(`Reply scheduled for ${day(thursday)}`);
    expect(posted()[0].deliverAt).toBe(thursday);
    expect(article('On Thursday then.').textContent).toContain('in 2 days');
  });

  it('refuses a time that has passed while the dialog was open, and sends nothing', async () => {
    await show();
    type('Reply', 'Soon.');
    schedule();
    fireEvent.change(when(), { target: { value: '2026-10-20T10:05' } });
    vi.setSystemTime(new Date(2026, 9, 20, 10, 6));
    fireEvent.submit(when().form as HTMLFormElement);
    expect(within(dialog()).getByRole('alert').textContent).toBe(
      'Choose a time in the future.'
    );
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(posted()).toEqual([]);
    expect(screen.getByRole('textbox', { name: 'Reply' }).textContent).toBe(
      'Soon.'
    );
  });

  it('refuses a time that the clocks skip, instead of sending it an hour later', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    await show();
    type('Reply', 'Good morning.');
    schedule();
    fireEvent.change(when(), { target: { value: '2027-03-14T02:30' } });
    fireEvent.submit(when().form as HTMLFormElement);
    expect(within(dialog()).getByRole('alert').textContent).toContain(
      'clocks go forward'
    );
    expect(posted()).toEqual([]);
    fireEvent.change(when(), { target: { value: '2027-03-14T03:30' } });
    fireEvent.submit(when().form as HTMLFormElement);
    await said('Reply scheduled for');
    expect(posted()[0].deliverAt).toBe('2027-03-14T07:30:00.000Z');
  });

  it('offers no time before the least wait is over, and says why', async () => {
    server.minimum = true;
    vi.setSystemTime(new Date(2026, 9, 20, 17, 45));
    minimumAt = new Date(2026, 9, 20, 18, 15).toISOString();
    await show();
    type('Reply', 'Under Settings.');
    schedule();
    expect(dialog().textContent).toContain(
      'because of the minimum response time'
    );
    expect(
      within(dialog()).queryByRole('button', { name: /Later today/ })
    ).toBeNull();
    expect(
      within(dialog()).getByRole('button', { name: /^Tomorrow.*21/ })
    ).toBeTruthy();
    expect(when().min).toBe('2026-10-20T18:15');
  });

  it('warns when the time is past the deadline, and takes it all the same', async () => {
    server.conversation.respondBy = new Date(2026, 9, 27).toISOString();
    await show();
    type('Reply', 'Under Settings.');
    schedule();
    expect(dialog().textContent).not.toContain('misses it');
    fireEvent.change(when(), { target: { value: '2026-10-28T09:00' } });
    expect(dialog().textContent).toContain('The response target is due');
    fireEvent.submit(when().form as HTMLFormElement);
    await said('Reply scheduled for');
  });

  it('leaves the server alone while a reply waits longer than a timer can', async () => {
    server.messages.push({
      ...held('m2', 'See you in March.', 0),
      deliverAt: new Date(2027, 2, 1, 9, 0).toISOString(),
      timeChosen: true,
    });
    settle();
    await show();
    const loads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => /conversations\/c1\/?$/.test(`${url}`))
        .length;
    const before = loads();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(loads()).toBe(before);
  });

  it('is there in a resolved conversation, for a reply only', async () => {
    server.conversation.status = 'resolved';
    await show();
    openMenu();
    expect(button('Schedule send…')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /Send and resolve/ })
    ).toBeNull();
    click('Internal note');
    expect(screen.queryByRole('button', { name: 'Schedule send…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send options' })).toBeNull();
  });

  it('keeps the text when it cannot be scheduled', async () => {
    await show();
    type('Reply', 'Good morning.');
    schedule();
    vi.mocked(fetch).mockImplementationOnce(async () =>
      Response.json({ error: 'No' }, { status: 500 })
    );
    fireEvent.click(within(dialog()).getByRole('button', { name: /Tomorrow/ }));
    await screen.findByRole('alert');
    expect(screen.getByRole('textbox', { name: 'Reply' }).textContent).toBe(
      'Good morning.'
    );
  });

  it('can be moved to another time by a colleague of its author', async () => {
    server.messages.push({
      ...held('m2', 'Good morning.', 30, 'a2'),
      deliverAt: tomorrow,
      timeChosen: true,
    });
    settle();
    await show();
    const scheduled = article('Good morning.');
    fireEvent.click(
      within(scheduled).getByRole('button', { name: 'Change time' })
    );
    expect(when().value).toBe('2026-10-21T09:00');
    fireEvent.change(when(), { target: { value: '2026-10-22T14:30' } });
    fireEvent.submit(when().form as HTMLFormElement);
    await said(`Reply scheduled for ${day(thursday)}`);
    expect(
      within(article('Good morning.')).getByText(
        `Scheduled for ${day(thursday)}`
      )
    ).toBeTruthy();
  });

  it('says so when the reply went out before its new time was saved', async () => {
    server.messages.push({
      ...held('m2', 'Good morning.', 30, 'a2'),
      timeChosen: true,
    });
    settle();
    await show();
    click('Change time');
    release();
    fireEvent.click(within(dialog()).getByRole('button', { name: /Tomorrow/ }));
    await said('This reply has already been sent or deleted.');
  });

  it('goes out alone with Send now, and holds back no other', async () => {
    server.minimum = true;
    server.messages.push(held('m2', 'First', 30), held('m3', 'Second', 31), {
      ...held('m4', 'Tomorrow', 0),
      deliverAt: tomorrow,
      timeChosen: true,
    });
    settle();
    await show();
    const send = (text: string) =>
      within(article(text)).getByRole('button', { name: /now$/ }).textContent;
    expect([send('First'), send('Second'), send('Tomorrow')]).toEqual([
      'Send now',
      'Send 2 now',
      'Send now',
    ]);
  });
});

describe('a held reply in the thread', () => {
  beforeEach(() => {
    server.messages.push(held('m2', 'Under Settings.', 30));
    settle();
  });

  it('goes out early with those before it', async () => {
    server.messages.push(held('m3', 'And as PDF.', 40));
    settle();
    await show();
    const second = article('And as PDF.');
    fireEvent.click(within(second).getByRole('button', { name: 'Send 2 now' }));
    await said('Scheduled reply sent');
    expect(screen.queryByText(/^Scheduled for/)).toBeNull();
    expect(within(second).queryAllByRole('button')).toEqual([]);
  });

  it('turns into a sent reply by itself at its time, and keeps the focus its button had', async () => {
    await show();
    const reply = article('Under Settings.');
    within(reply).getByRole('button', { name: 'Edit' }).focus();
    vi.setSystemTime(at(30));
    release();
    await act(() => vi.advanceTimersByTimeAsync(31 * 60_000));
    await said('Scheduled reply sent');
    expect(within(reply).queryByText(/^Scheduled for/)).toBeNull();
    expect(document.activeElement).toBe(reply);
  });

  it('can be rewritten by its author alone', async () => {
    server.messages.push(held('m3', 'From Joan', 40, 'a2'));
    settle();
    await show();
    expect(
      within(article('From Joan')).queryByRole('button', { name: 'Edit' })
    ).toBeNull();
    const mine = article('Under Settings.');
    fireEvent.click(within(mine).getByRole('button', { name: 'Edit' }));
    const save = within(mine).getByRole('button', { name: 'Save' });
    expect(save).toHaveProperty('disabled', true);
    const box = within(mine).getByRole('textbox');
    box.innerHTML = 'Under Settings, Export.';
    fireEvent.input(box);
    fireEvent.click(save);
    await screen.findByText('Under Settings, Export.');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(mine).getByRole('button', { name: 'Edit' })
      )
    );
  });

  it('keeps what its author types while the text before it is being saved', async () => {
    await show();
    const mine = article('Under Settings.');
    fireEvent.click(within(mine).getByRole('button', { name: 'Edit' }));
    const write = (text: string) => {
      const box = within(mine).getByRole('textbox');
      box.innerHTML = text;
      fireEvent.input(box);
    };
    const save = () =>
      fireEvent.click(within(mine).getByRole('button', { name: 'Save' }));
    const stored = () => server.messages.find(m => m.id === 'm2')?.body;
    let answer = () => {};
    gate = new Promise(resolve => {
      answer = resolve;
    });
    write('Under Settings, Export.');
    save();
    await waitFor(() => expect(stored()).toBe('Under Settings, Export.'));
    write('Under Settings, Export, CSV.');
    await act(async () => answer());
    await waitFor(() =>
      expect(within(mine).getByRole('button', { name: 'Save' })).toHaveProperty(
        'disabled',
        false
      )
    );
    expect(within(mine).getByRole('textbox').textContent).toBe(
      'Under Settings, Export, CSV.'
    );
    save();
    await waitFor(() => expect(stored()).toBe('Under Settings, Export, CSV.'));
    await waitFor(() => expect(within(mine).queryByRole('textbox')).toBeNull());
  });

  it('puts what its author was typing into the reply box when it goes out first', async () => {
    await show();
    const mine = article('Under Settings.');
    fireEvent.click(within(mine).getByRole('button', { name: 'Edit' }));
    const box = within(mine).getByRole('textbox');
    box.innerHTML = 'Under Settings, Export.';
    fireEvent.input(box);
    release();
    server.minimum = false;
    fireEvent.click(within(mine).getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Your changed text is in the reply box.'
    );
    expect(screen.getByRole('textbox', { name: 'Reply' }).textContent).toBe(
      'Under Settings, Export.'
    );
    expect(within(mine).getByText('Under Settings.')).toBeTruthy();
  });

  it('is deleted only after a question, and focus stays in the thread', async () => {
    await show();
    fireEvent.click(
      within(article('Under Settings.')).getByRole('button', { name: 'Delete' })
    );
    const dialog = await screen.findByRole('dialog', { name: 'Delete' });
    expect(dialog.textContent).toContain('The customer will not receive it.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await said('Scheduled reply deleted');
    expect(screen.queryByText('Under Settings.')).toBeNull();
    expect(document.activeElement).toBe(article('How do I export?'));
  });

  it('warns that the customer has written since', async () => {
    server.messages.splice(1, 0, asked('m4', 'Never mind, found it', -2));
    await show();
    expect(article('Under Settings.').textContent).toContain(
      'The customer wrote again after this reply was written.'
    );
  });

  it('warns no longer once a later scheduled reply answers them', async () => {
    server.messages.splice(1, 0, asked('m4', 'Never mind, found it', -2));
    server.messages.push({
      ...held('m5', 'Glad to hear.', 41),
      createdAt: at(-1),
    });
    await show();
    expect(screen.queryByText(/The customer wrote again/)).toBeNull();
  });
});

describe('a deadline that a scheduled reply meets', () => {
  it.each(['pending', 'resolved'])(
    'no longer counts down beside the conversation, to be %s then',
    async heldStatus => {
      server.messages.push(held('m9', 'Glad to help.', 30));
      Object.assign(server.conversation, { heldStatus, replyBy: at(60) });
      settle();
      await show();
      const deadline = screen.getByText('Next reply by').parentElement;
      expect(deadline?.textContent).toContain(clockTime(60));
      expect(deadline?.textContent).not.toContain('Due in');
    }
  );
});

describe('the inbox', () => {
  const inbox = async () => {
    window.history.replaceState(null, '', '/support/conversations/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findAllByText('Export');
  };

  it('shows when a held reply arrives in place of how long the customer waits', async () => {
    server.messages.push(held('m2', 'Under Settings.', 30));
    settle();
    Object.assign(server.conversation, { slaDueAt: at(60) });
    await inbox();
    const [item] = screen.getAllByRole('listitem');
    expect(item?.textContent).toContain(`Scheduled ${clockTime(30)}`);
    expect(item?.textContent).not.toContain('Due in');
  });

  it('shows the wait again, and the deadline, once the customer has written since', async () => {
    server.messages.push(held('m2', 'Under Settings.', 30));
    settle();
    Object.assign(server.conversation, {
      heldStatus: 'open',
      slaDueAt: at(60),
    });
    await inbox();
    const [item] = screen.getAllByRole('listitem');
    expect(item?.textContent).toContain('30 min');
    expect(item?.textContent).toContain(`Scheduled for ${clockTime(30)}`);
    expect(item?.textContent).toContain('Due in');
  });

  it('lists them in a view of their own, which says what belongs there while it is empty', async () => {
    await inbox();
    const nav = screen.getByRole('navigation', { name: 'Views and inboxes' });
    const entry = within(nav).getByRole('button', { name: /^Scheduled/ });
    fireEvent.click(entry);
    await screen.findByText('No scheduled replies.');
    expect(entry.getAttribute('aria-current')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('offers no such view where no tier has a least wait', async () => {
    server.me.minResponse = false;
    server.minimum = false;
    await inbox();
    expect(screen.queryByRole('button', { name: /^Scheduled/ })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Scheduled' })).toBeNull();
  });

  it('offers it there too once a reply has a chosen time', async () => {
    server.me.minResponse = false;
    server.minimum = false;
    server.messages.push({ ...held('m2', 'Later.', 30), timeChosen: true });
    settle();
    await inbox();
    expect(button(/^Scheduled/)).toBeTruthy();
  });

  it('says how many replies of several will be scheduled, and how many were', async () => {
    server.others = [
      { ...server.conversation, id: 'c2', reference: 'DG-1001' },
    ];
    await inbox();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    click('Reply to all');
    const dialog = await screen.findByRole('dialog', { name: 'Reply to all' });
    expect(dialog.textContent).toContain('minimum response time: 1 of 2.');
    const box = within(dialog).getByRole('textbox');
    box.innerHTML = 'Fixed in 2.1.';
    fireEvent.input(box);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await said('Replies sent: 1. Scheduled: 1.');
  });
});

describe('an automated message', () => {
  it('stands on the team’s side, named as what it is and by the rule that sent it', async () => {
    server.messages.push({
      ...asked('m9', 'We answer within a day.', -1),
      authorType: 'system',
      automation: 'first-reply',
      contactName: null,
    });
    await show();
    const sent = article('We answer within a day.');
    expect(sent.dataset).toMatchObject({ author: 'agent', automated: '' });
    expect(sent.querySelector('strong')?.textContent).toBe('Automated message');
    expect(sent.textContent).toContain(' · first-reply · ');
    // No initials, which would read as a person's.
    expect(sent.querySelector('.sa-avatar')?.textContent).toBe('');
    expect(sent.dataset.internal).toBe('false');
  });
});

describe('the people on a conversation', () => {
  const section = () =>
    screen.getByText('Participants').closest('details') as HTMLElement;
  const listed = () =>
    within(section())
      .getAllByRole('listitem')
      .map(li => li.textContent);
  const search = (text: string) => {
    const box = within(section()).getByRole('searchbox');
    fireEvent.change(box, { target: { value: text } });
  };
  const confirm = async (name: string) => {
    const dialog = await screen.findByRole('dialog', { name });
    const text = dialog.textContent;
    fireEvent.click(within(dialog).getByRole('button', { name }));
    return text;
  };

  it('lists the main contact first and counts the others beside their name', async () => {
    server.people.push(person('p2', 'Bob'), person('p3', 'Cleo'));
    await show();
    expect(listed()).toEqual([
      expect.stringMatching(/Ada.*Main contact/),
      expect.stringContaining('Bob'),
      expect.stringContaining('Cleo'),
    ]);
    expect(document.querySelector('.sa-convo-sub')?.textContent).toContain(
      'Ada and 2 others'
    );
    expect(section().textContent).toContain('Only Ada gets replies by email.');
    click('and 2 others');
    expect(document.activeElement).toBe(section().querySelector('summary'));
  });

  it('marks who cannot read it yet, counts them as no reader, and asks before giving access', async () => {
    server.people.push(
      person('p2', 'Bob', { unconfirmed: true, locked: true })
    );
    await show();
    expect(listed()[1]).toContain(
      'bob@example.test · Unverified · No access yet'
    );
    expect(document.querySelector('.sa-convo-sub')?.textContent).not.toContain(
      'other'
    );
    // Nobody else reads it, so taking Ada out leaves no reader.
    click('Remove Ada from this conversation');
    const dialog = await screen.findByRole('dialog', { name: 'Remove' });
    expect(dialog.textContent).toContain('Ada is the last person who can read');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    click('Give access to Bob');
    expect(await confirm('Give access')).toContain(
      'Nobody has confirmed that this address belongs to Bob (bob@example.test). They will be able to read all messages'
    );
    await said('Bob can now read this conversation');
    expect(document.querySelector('.sa-convo-sub')?.textContent).toContain(
      'Ada and 1 other'
    );
    expect(screen.queryByText('Give access')).toBeNull();
  });

  it('says that nobody reads the replies once only people without access are left, unless they are mailed', async () => {
    server.people = [
      person('p1', 'Ada', { main: true, removedAt: at(0) }),
      person('p2', 'Bob', { unconfirmed: true, locked: true }),
    ];
    await show();
    expect(
      screen.getAllByText('Nobody can read replies here. Add a person first.')
    ).toHaveLength(2);
    cleanup();
    server.people = [
      person('p1', 'Ada', {
        main: true,
        unconfirmed: true,
        locked: true,
        mailed: true,
      }),
    ];
    await show();
    expect(screen.queryByText(/Nobody can read replies here/)).toBeNull();
  });

  it('says who gets replies by email as the server has it, and never of more', async () => {
    const says = async (...mailed: boolean[]) => {
      server.people = ['Ada', 'Bob', 'Cleo'].map((name, i) =>
        person(`p${i + 1}`, name, { main: i === 0, mailed: mailed[i] ?? false })
      );
      await show();
      const text = section().textContent;
      cleanup();
      return text;
    };
    expect(await says(true, true, true)).toContain(
      'Everyone above gets replies by email.'
    );
    expect(await says(false, true, true)).toContain(
      'Bob and Cleo get replies by email.'
    );
    expect(await says(false, false, false)).toContain(
      'Nobody here gets replies by email.'
    );
  });

  it('removes someone at once, keeps them listed apart, and takes them back', async () => {
    server.people.push(person('p2', 'Bob'));
    await show();
    click('Remove Bob from this conversation');
    await said('Bob can no longer read this conversation');
    expect(within(section()).getByText('Removed')).toBeTruthy();
    const back = button('Add back Bob to this conversation');
    await waitFor(() => expect(document.activeElement).toBe(back));
    fireEvent.click(back);
    await said('Bob can now read this conversation');
    expect(within(section()).queryByText('Removed')).toBeNull();
    expect(server.people[1]?.removedAt).toBeNull();
  });

  it.each([
    ['held', 'One of these conversations has a scheduled reply.'],
    ['removed', 'Someone who can read one of these conversations was removed'],
    ['direction', 'Open the other one and merge it into this one.'],
    ['changed', 'A customer’s address changed since you opened'],
  ])('says why a merge was refused: %s', async (refusal, reason) => {
    server.refusal = refusal;
    server.others = [
      {
        ...server.conversation,
        id: 'c2',
        reference: 'DG-1001',
        subject: 'Import',
      },
    ];
    await show();
    click('More options');
    // jsdom has no popover, so the menu's entries stay hidden to it.
    fireEvent.click(
      screen.getByRole('button', { name: 'Merge into…', hidden: true })
    );
    const dialog = await screen.findByRole('dialog', { name: 'Merge into…' });
    const pick = async () => {
      fireEvent.change(within(dialog).getByRole('searchbox'), {
        target: { value: 'import' },
      });
      fireEvent.click(
        await within(dialog).findByRole('button', { name: /DG-1001/ })
      );
      return confirm('Merge');
    };
    await pick();
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      reason
    );
    if (refusal !== 'changed') return;
    // The next attempt names the address they go by now.
    await screen.findAllByText(/new@example\.test/);
    expect(await pick()).toContain('new@example.test');
  });

  it('asks before adding back someone who only claims their address', async () => {
    server.people.push(
      person('p2', 'Bob', { unconfirmed: true, removedAt: at(0) })
    );
    await show();
    click('Add back Bob to this conversation');
    expect(await confirm('Add back')).toContain(
      'Nobody has confirmed that this address belongs to Bob (bob@example.test).'
    );
    await said('Bob can now read this conversation');
    expect(server.people[1]?.removedAt).toBeNull();
  });

  it('warns before the last person who can read it goes, and says so from then on', async () => {
    await show();
    click('Remove Ada from this conversation');
    expect(await confirm('Remove')).toContain(
      'Ada is the last person who can read this conversation.'
    );
    await said('Ada can no longer read this conversation');
    expect(
      screen.getAllByText('Nobody can read replies here. Add a person first.')
    ).toHaveLength(2);
    expect(document.querySelector('.sa-convo-sub')?.textContent).toContain(
      'Ada (Removed)'
    );
  });

  it('warns before the last one too while the removal before it is under way', async () => {
    server.people.push(person('p2', 'Dan'));
    let answer = () => {};
    gate = new Promise(resolve => {
      answer = resolve;
    });
    await show();
    click('Remove Ada from this conversation');
    click('Remove Dan from this conversation');
    expect(await confirm('Remove')).toContain(
      'Dan is the last person who can read this conversation.'
    );
    await act(async () => answer());
    await said('Dan can no longer read this conversation');
    expect(server.people.map(p => p.removedAt !== null)).toEqual([true, true]);
  });

  it('warns before the last one too while the list still shows someone removed', async () => {
    server.people.push(person('p2', 'Dan'));
    await show();
    down = true;
    click('Remove Ada from this conversation');
    await said('Ada can no longer read this conversation');
    expect(button('Remove Ada from this conversation')).toBeTruthy();
    click('Remove Dan from this conversation');
    expect(await confirm('Remove')).toContain(
      'Dan is the last person who can read this conversation.'
    );
  });

  it('takes a second click on Remove for the same one', async () => {
    server.people.push(person('p2', 'Dan'));
    let answer = () => {};
    gate = new Promise(resolve => {
      answer = resolve;
    });
    await show();
    click('Remove Ada from this conversation');
    gate = undefined;
    server.refuses = 'p1';
    click('Remove Ada from this conversation');
    await act(() => new Promise(resolve => setTimeout(resolve, 20)));
    expect(screen.queryByRole('alert')).toBeNull();
    click('Remove Dan from this conversation');
    expect(await confirm('Remove')).toContain(
      'Dan is the last person who can read this conversation.'
    );
    await act(async () => answer());
  });

  it('does not count someone as gone whose removal failed', async () => {
    server.people.push(person('p2', 'Dan'), person('p3', 'Eve'));
    await show();
    server.refuses = 'p1';
    click('Remove Ada from this conversation');
    await screen.findByRole('alert');
    server.refuses = null;
    click('Remove Dan from this conversation');
    await said('Dan can no longer read this conversation');
    // Ada still reads along, so Eve is not the last.
    click('Remove Eve from this conversation');
    await said('Eve can no longer read this conversation');
  });

  it('does not call them the last while a company reads along', async () => {
    Object.assign(server.conversation, {
      companyId: 'k1',
      sharedWithCompany: true,
    });
    await show();
    expect(section().textContent).toContain(
      'Shared with Acme: everyone there can read this.'
    );
    click('Remove Ada from this conversation');
    await said('Ada can no longer read this conversation');
    expect(screen.queryByText(/Nobody can read replies here/)).toBeNull();
  });

  it('adds an address nobody has yet, after saying what they will see', async () => {
    await show();
    search('dan@example.test');
    fireEvent.click(await screen.findByText('Add dan@example.test'));
    expect(await confirm('Add person')).toContain(
      'dan@example.test will be able to read all messages in this conversation, but not the internal notes. An email tells them about it.'
    );
    await said('dan@example.test can now read this conversation');
    expect(listed()).toHaveLength(2);
  });

  it('asks before adding a known contact too, and adds nobody when the answer is no', async () => {
    server.contacts = [
      { id: 'p2', name: 'Bob', email: 'bob@example.test' },
      { id: 'p1', name: 'Ada', email: 'ada@example.test' },
    ];
    server.me.invitingInboxes = [];
    await show();
    search('example.test');
    const found = await screen.findByRole('button', { name: /^Bob/ });
    // Who is on it already is not offered again.
    expect(
      within(section()).queryByRole('button', { name: /^Ada ada@/ })
    ).toBeNull();
    fireEvent.click(found);
    const dialog = await screen.findByRole('dialog', { name: 'Add person' });
    expect(dialog.textContent).toContain('Bob (bob@example.test)');
    expect(dialog.textContent).not.toContain('An email tells them');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(listed()).toHaveLength(1);
    // The option that had focus is gone.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(section()).getByRole('searchbox')
      )
    );
  });

  it('adds the holder of an address, not the visitor who had only typed it', async () => {
    server.people.push(
      person('p9', 'Bob', { unconfirmed: true, removedAt: at(0) })
    );
    server.contacts = [{ id: 'p9', name: 'Bob', email: 'bob@example.test' }];
    await show();
    search('bob@example.test');
    fireEvent.click(await screen.findByText('Add bob@example.test'));
    expect(
      within(section()).queryByRole('button', { name: /^Bob bob@/ })
    ).toBeNull();
    await confirm('Add person');
    await said('bob@example.test can now read this conversation');
    expect(server.people.map(p => [p.id, Boolean(p.removedAt)])).toEqual([
      ['p1', false],
      ['p9', true],
      ['new', false],
    ]);
  });

  it('marks an account that only claims an address, and offers the address beside it', async () => {
    server.contacts = [
      { id: 'p8', name: 'Bob', email: 'bob@example.test', unconfirmed: true },
    ];
    await show();
    search('bob@example.test');
    const claimed = await screen.findByRole('button', { name: /^Bob/ });
    expect(claimed.textContent).toBe('Bob bob@example.test · Unverified');
    fireEvent.click(screen.getByText('Add bob@example.test'));
    await confirm('Add person');
    await said('bob@example.test can now read this conversation');
    expect(server.people.at(-1)?.id).toBe('new');
  });

  it('says why someone cannot be added whose address was kept out', async () => {
    server.contacts = [
      {
        id: 'refused',
        name: 'Bob',
        email: 'bob@example.test',
        unconfirmed: true,
      },
    ];
    await show();
    search('bob');
    fireEvent.click(await screen.findByRole('button', { name: /^Bob/ }));
    await confirm('Add person');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Someone with this address was removed. Add them back first.'
    );
    expect(listed()).toHaveLength(1);
  });

  it('offers an address that has a contact only as that contact', async () => {
    server.contacts = [{ id: 'p2', name: 'Bob', email: 'bob@example.test' }];
    await show();
    search('BOB@example.test');
    await screen.findByRole('button', { name: /^Bob/ });
    expect(screen.queryByText(/^Add bob@/i)).toBeNull();
  });
});
