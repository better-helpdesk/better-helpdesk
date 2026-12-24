// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { translator } from '../ui/i18n';
import { type AdminContext, AdminProvider } from './context';
import { adminStrings } from './i18n';
import { ConversationList, type ConversationRow } from './inbox';

afterEach(cleanup);

const row = (id: string): ConversationRow => ({
  id,
  reference: `DG-${id}`,
  subject: id,
  type: 'question',
  status: 'open',
  priority: 'normal',
  inbox: 'support',
  waitingSince: null,
  lastMessageAt: new Date().toISOString(),
  assigneeId: null,
  tags: [],
});

const context = {
  t: translator('en', adminStrings.en),
  locale: 'en',
  href: () => '#',
  inboxName: (key: string) => key,
  priorityName: (priority: string) => priority,
  route: {},
  me: {
    inboxes: ['support'],
    priorities: ['low', 'normal', 'high', 'urgent'],
    inboxHours: {
      support: {
        timeZone: 'Europe/Zurich',
        weekly: Object.fromEntries(
          ['mon', 'tue', 'wed', 'thu', 'fri'].map(d => [
            d,
            [['08:00', '17:00']],
          ])
        ),
      },
    },
  },
} as unknown as AdminContext;

const list = (
  rows: ConversationRow[],
  onOpen: (id: string) => void,
  route = {}
) => (
  <AdminProvider value={{ ...context, route }}>
    <ConversationList
      rows={rows}
      onOpen={onOpen}
      onTag={vi.fn()}
      onSelect={vi.fn()}
    />
  </AdminProvider>
);

it('highlights no conversation until the first j or k, which lands on the first row', () => {
  const onOpen = vi.fn();
  const { container } = render(list([row('a'), row('b')], onOpen));
  const active = () =>
    [...container.querySelectorAll('li[data-active="true"]')].map(
      li => li.textContent
    );

  expect(active()).toEqual([]);
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(onOpen).not.toHaveBeenCalled();

  fireEvent.keyDown(document.body, { key: 'j' });
  expect(active()).toHaveLength(1);
  expect(active()[0]).toContain('DG-a');
});

it('keeps the highlighted conversation when the rows re-sort', () => {
  const onOpen = vi.fn();
  const { rerender } = render(list([row('a'), row('b')], onOpen));

  fireEvent.keyDown(document.body, { key: 'j' });
  fireEvent.keyDown(document.body, { key: 'j' });
  rerender(list([row('b'), row('a'), row('c')], onOpen));
  fireEvent.keyDown(document.body, { key: 'Enter' });

  expect(onOpen).toHaveBeenCalledWith('b');
});

it('leaves Enter to a group of details, which opens and closes on it', () => {
  const onOpen = vi.fn();
  render(list([row('a')], onOpen));
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  details.append(summary);
  document.body.append(details);
  onTestFinished(() => details.remove());

  fireEvent.keyDown(document.body, { key: 'j' });
  expect(fireEvent.keyDown(summary, { key: 'Enter' })).toBe(true);
  expect(onOpen).not.toHaveBeenCalled();
});

it('leaves j to the text when typed in an editable field, and takes it from inside a shadow root', () => {
  const { container } = render(list([row('a'), row('b')], vi.fn()));
  const active = () => container.querySelectorAll('li[data-active="true"]');
  const editor = document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  editor.append(document.createElement('b'));
  document.body.append(editor);
  onTestFinished(() => editor.remove());

  fireEvent.keyDown(editor.firstChild as Element, { key: 'j' });
  expect(active()).toHaveLength(0);

  const host = document.createElement('div');
  const button = document.createElement('button');
  host.attachShadow({ mode: 'open' }).append(button);
  const field = document.createElement('input');
  host.shadowRoot?.append(field);
  document.body.append(host);
  onTestFinished(() => host.remove());

  fireEvent.keyDown(field, { key: 'j', composed: true });
  expect(active()).toHaveLength(0);
  fireEvent.keyDown(button, { key: 'j', composed: true });
  expect(active()).toHaveLength(1);
});

it('leaves j to the text in an element made editable without the attribute', () => {
  const { container } = render(list([row('a'), row('b')], vi.fn()));
  const editor = document.createElement('div');
  // A document in design mode, say: jsdom does not compute isContentEditable.
  Object.defineProperty(editor, 'isContentEditable', { value: true });
  document.body.append(editor);
  onTestFinished(() => editor.remove());

  fireEvent.keyDown(editor, { key: 'j' });
  expect(container.querySelectorAll('li[data-active="true"]')).toHaveLength(0);
});

it('ignores a keydown without a key, as autofill sends to the field it fills', () => {
  render(list([row('a')], vi.fn()));
  const field = document.createElement('input');
  document.body.append(field);
  onTestFinished(() => field.remove());
  const errors: unknown[] = [];
  const onError = (e: ErrorEvent) => errors.push(e.error);
  window.addEventListener('error', onError);
  onTestFinished(() => window.removeEventListener('error', onError));

  field.dispatchEvent(new Event('keydown', { bubbles: true }));
  expect(errors).toEqual([]);
});

it('marks the open conversation and moves on from it with j', () => {
  const onOpen = vi.fn();
  const { container } = render(
    list([row('a'), row('b'), row('c')], onOpen, { conversation: 'b' })
  );
  expect(container.querySelector('li[aria-current]')?.textContent).toContain(
    'DG-b'
  );

  fireEvent.keyDown(document.body, { key: 'j' });
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(onOpen).toHaveBeenCalledWith('c');
});

it('takes no keys while the list is hidden behind an open thread', () => {
  const onOpen = vi.fn();
  const { container } = render(
    list([row('a'), row('b')], onOpen, { conversation: 'a' })
  );
  const rows = container.querySelector('.sa-rows') as HTMLElement;
  rows.checkVisibility = () => false;

  fireEvent.keyDown(document.body, { key: 'j' });
  fireEvent.keyDown(document.body, { key: 'Enter' });
  expect(onOpen).not.toHaveBeenCalled();
});

it('shows until when a snoozed conversation wakes in place of how long it waited', () => {
  vi.useFakeTimers({ now: new Date(2026, 9, 5, 12), toFake: ['Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const until = new Date(2026, 9, 12, 9);
  const { container } = render(
    list(
      [
        {
          ...row('a'),
          status: 'pending',
          waitingSince: new Date(Date.now() - 3 * 3600_000).toISOString(),
          snoozedUntil: until.toISOString(),
        },
      ],
      vi.fn()
    )
  );
  const time = container.querySelector('.sa-row-time');
  expect(time?.textContent).toBe('until Mon 12 Oct, 09:00');
});

it('marks only unread conversations as unread, waiting or not', () => {
  const { container } = render(
    list(
      [
        { ...row('a'), unread: true },
        { ...row('b'), waitingSince: new Date().toISOString(), unread: false },
      ],
      vi.fn()
    )
  );
  const links = [...container.querySelectorAll('.sa-rows a')].map(
    a => a.textContent
  );
  expect(links).toEqual(['Unread DG-a a', 'DG-b b']);
  expect(container.querySelectorAll('li[data-unread]')).toHaveLength(1);
});

it('stacks the agents viewing a conversation on its row', () => {
  const { getByRole } = render(
    list(
      [
        {
          ...row('a'),
          viewers: [
            { id: 'a2', name: 'Grace Hopper' },
            { id: 'a3', name: 'Linus' },
            { id: 'a4', name: 'Ken' },
          ],
        },
      ],
      vi.fn()
    )
  );
  const stack = getByRole('img', {
    name: 'Grace Hopper and 2 others are viewing',
  });
  expect(stack.textContent).toBe('GHLK');
});

it('colours the wait by open hours in an inbox with hours, by the clock in one without', () => {
  // Monday 26 October 09:00 in Zurich, the first Monday after DST ends.
  vi.useFakeTimers({ now: new Date('2026-10-26T08:00:00Z'), toFake: ['Date'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  // Friday 17:30, after closing.
  const waitingSince = '2026-10-23T15:30:00Z';
  const { container } = render(
    list(
      [
        { ...row('a'), waitingSince },
        { ...row('b'), inbox: 'sales', waitingSince },
      ],
      vi.fn()
    )
  );
  const tones = [...container.querySelectorAll('.sa-row-time .sa-pill')].map(
    p => p.getAttribute('data-tone')
  );
  expect(tones).toEqual([null, 'late']);
});

it('leaves Enter on a button in the open thread to that button', () => {
  const onOpen = vi.fn();
  render(list([row('a'), row('b')], onOpen, { conversation: 'a' }));
  const button = document.createElement('button');
  document.body.append(button);
  onTestFinished(() => button.remove());

  fireEvent.keyDown(document.body, { key: 'j' });
  fireEvent.keyDown(button, { key: 'Enter' });
  expect(onOpen).not.toHaveBeenCalled();
});
