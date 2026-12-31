// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import type { Prompt } from './prompt';
import { Widget } from './widget';

// jsdom has no layout, so nothing can scroll.
Element.prototype.scrollIntoView = () => {};

const pricing: Prompt = {
  id: 'pricing-greeting',
  text: 'Questions about **pricing**? Ask us.',
  lang: 'en',
  token: 'first',
  once: 'visit',
  on: { page: { path: '/pricing', afterSeconds: 3 } },
};
const failed: Prompt = {
  id: 'export-failed',
  text: 'Did the export fail? We can look.',
  lang: 'en',
  token: 'other',
  once: 'visit',
  on: { event: 'export-failed' },
};

/** What the server answers with, and what was posted to it. */
let session: Record<string, unknown>;
let posts: { path: string; body: Record<string, unknown> }[];
let thread: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'Date'],
    now: new Date('2026-12-01T09:00:00Z'),
  });
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/pricing');
  posts = [];
  thread = {
    conversation: { id: 'c1', reference: 'DG-1000', type: 'question' },
    messages: [],
    attachments: [],
  };
  session = {
    identified: true,
    name: 'Ada',
    email: 'ada@example.test',
    orgs: [],
    types: ['question', 'bug'],
    help: false,
    uploads: false,
    team: [],
    teamName: 'Acme',
    inbox: null,
    conversations: [],
    prompts: [pricing],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input).replace(/^\/api\/support\//, '');
      if (init?.body) posts.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json(
        path.startsWith('widget/session')
          ? session
          : path === 'widget/conversations/'
            ? { conversation: { id: 'c1', reference: 'DG-1000' } }
            : path === 'widget/conversations/c1/'
              ? thread
              : {}
      );
    })
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const reported = new Map<string, string>();
const visit = async (
  props: Partial<React.ComponentProps<typeof Widget>> = {}
) => {
  reported.clear();
  const page = render(
    <Widget
      api="/api/support"
      inbox="support"
      locale="en"
      errors={() => []}
      reported={reported}
      {...props}
    />
  );
  await act(async () => {});
  return page;
};
const wait = (seconds: number) =>
  act(async () => void vi.advanceTimersByTime(seconds * 1000));
const card = () => screen.queryByRole('region', { name: 'Automated message' });
const launcher = () => screen.getByRole('button', { name: /support|Close/i });
const button = (name: string) => screen.getByRole('button', { name });
const write = (text: string) => {
  const box = document.querySelector('form .rt-input') as HTMLElement;
  box.textContent = text;
  fireEvent.input(box);
};
const send = async () => {
  await act(
    async () => void fireEvent.submit(document.querySelector('form') as Element)
  );
  await act(async () => {});
};
const created = () => posts.find(p => p.path === 'widget/conversations/')?.body;

describe('an automated message on a page', () => {
  it('shows beside the closed launcher once the page was open for its time', async () => {
    await visit();
    await wait(2);
    expect(card()).toBeNull();
    await wait(1);
    expect(card()?.textContent).toContain('Acme · Automated message');
    expect(card()?.querySelector('strong')?.textContent).toBe('pricing');
    expect(screen.getByRole('status').textContent).toBe(
      'Automated message: Questions about pricing? Ask us.'
    );
    expect(launcher().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(document.body);
    // Nobody hears of it until it is answered.
    expect(posts).toEqual([]);
  });

  it('keeps to its pages, also when the site changes them without a load', async () => {
    session.prompts = [
      { ...pricing, id: 'exact' },
      {
        ...pricing,
        id: 'docs',
        text: 'Lost in the docs?',
        on: {
          page: { path: { source: '^/docs/', flags: 'i' }, afterSeconds: 2 },
        },
      },
    ];
    history.replaceState(null, '', '/pricing-old');
    await visit();
    await wait(10);
    expect(card()).toBeNull();

    history.pushState(null, '', '/pricing/');
    await wait(4);
    expect(card()?.textContent).toContain('Questions about pricing');
    history.pushState(null, '', '/Docs/start');
    await wait(1);
    expect(card()).toBeNull();
    await wait(1);
    expect(card()?.textContent).toContain('Lost in the docs?');
  });

  it('does not count the time a page was in the background', async () => {
    await visit();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await wait(60);
    hidden.mockRestore();
    await wait(2);
    expect(card()).toBeNull();
    await wait(1);
    expect(card()).toBeTruthy();
  });

  it('waits while someone types or has a dialog open', async () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<input type="email"><div role="dialog" aria-modal="true"></div>'
    );
    const field = document.querySelector('input') as HTMLElement;
    field.focus();
    await visit();
    await wait(5);
    expect(card()).toBeNull();
    field.blur();
    await wait(1);
    expect(card()).toBeNull();
    document.querySelector('[role="dialog"]')?.remove();
    await wait(1);
    expect(card()).toBeTruthy();
  });

  it('gives way to an answer from a person', async () => {
    session.conversations = [{ id: 'c1', status: 'pending', unread: true }];
    await visit();
    await wait(10);
    expect(card()).toBeNull();
    expect(document.querySelector('.badge')?.textContent).toBe('1');
  });

  it('is not part of a support page', async () => {
    await visit({ inline: true });
    await wait(10);
    expect(card()).toBeNull();
  });

  it('shows one for a page, however many match, and one for what the page reports', async () => {
    session.prompts = [pricing, { ...pricing, id: 'second' }, failed];
    await visit();
    await wait(3);
    fireEvent.click(button('Dismiss this message'));
    await wait(30);
    expect(card()).toBeNull();
    reported.set('export-failed', '/pricing');
    await wait(1);
    expect(card()?.textContent).toContain('Did the export fail?');
  });

  it('lets no other follow on the page where someone closes one that came along', async () => {
    const anywhere = { page: { afterSeconds: 2 } };
    session.prompts = [
      { ...pricing, on: anywhere },
      { ...pricing, id: 'second', on: anywhere },
    ];
    await visit();
    await wait(2);
    history.pushState(null, '', '/about');
    await wait(5);
    fireEvent.click(button('Dismiss this message'));
    await wait(30);
    expect(card()).toBeNull();
  });

  it('forgets what a page reported once it is left', async () => {
    session.prompts = [failed];
    await visit();
    reported.set('export-failed', '/pricing');
    history.pushState(null, '', '/account');
    await wait(1);
    history.pushState(null, '', '/pricing');
    await wait(2);
    expect(card()).toBeNull();
  });
});

describe('how often it shows', () => {
  const dismissed = async () => {
    const page = await visit();
    await wait(3);
    const shown = card() !== null;
    if (shown) {
      const close = button('Dismiss this message');
      close.focus();
      fireEvent.keyDown(close, { key: 'Escape' });
      expect(card()).toBeNull();
      expect(document.activeElement).toBe(launcher());
    }
    page.unmount();
    return shown;
  };

  it('is once a visit, once a person or once in some days, as the rule says', async () => {
    const days = { ...pricing, once: { days: 30 } };
    const person = { ...pricing, once: 'person' as const };
    for (const [prompts, later] of [
      [[pricing], [false, true, true]],
      [[days], [false, false, true]],
      [[person], [false, false, false]],
    ] as const) {
      localStorage.clear();
      sessionStorage.clear();
      session.prompts = prompts;
      expect(await dismissed()).toBe(true);
      expect(await dismissed()).toBe(later[0]);
      sessionStorage.clear();
      expect(await dismissed()).toBe(later[1]);
      sessionStorage.clear();
      vi.setSystemTime(Date.now() + 31 * 86_400_000);
      expect(await dismissed()).toBe(later[2]);
    }
  });

  /** Leaves the page and comes back to it, without loading it again. */
  const comeBack = async () => {
    history.pushState(null, '', '/');
    await wait(1);
    history.pushState(null, '', '/pricing');
    await wait(5);
  };
  const noStorage = () => {
    const full = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(key => {
        if (key.startsWith('helpdesk-prompts')) throw new Error('full');
      });
    onTestFinished(() => full.mockRestore());
  };

  it('is once a page load where the browser stores nothing', async () => {
    noStorage();
    await visit();
    await wait(3);
    fireEvent.click(button('Dismiss this message'));
    await comeBack();
    expect(card()).toBeNull();
  });

  it.each([
    ['', () => {}],
    [' where the browser stores nothing', noStorage],
  ])('comes back after its days on a page left open%s', async (_, setUp) => {
    setUp();
    session.prompts = [{ ...pricing, once: { days: 1 } }];
    await visit();
    await wait(3);
    fireEvent.click(button('Dismiss this message'));
    vi.setSystemTime(Date.now() + 23 * 3_600_000);
    await comeBack();
    expect(card()).toBeNull();
    vi.setSystemTime(Date.now() + 3_600_000);
    await comeBack();
    expect(card()).not.toBeNull();
  });
});

describe('answering it', () => {
  it('starts the conversation with the text they saw', async () => {
    // Its switch to share stands above the message.
    session.orgs = [{ id: 'org-a', name: 'Org A' }];
    await visit();
    await wait(3);
    session.prompts = [{ ...pricing, token: 'renewed' }];
    await act(async () => void fireEvent.click(button('Reply')));
    expect(card()).toBeNull();
    const panel = screen.getByRole('dialog');
    const bubble = panel.querySelector('.theirs') as HTMLElement;
    expect(bubble.textContent).toBe(
      'Questions about pricing? Ask us.Acme · Automated message'
    );
    expect(document.activeElement).toBe(
      within(panel).getByRole('textbox', { name: 'Message' })
    );
    write('What about 50 people?');
    await send();
    expect(created()).toMatchObject({
      body: 'What about 50 people?',
      prompt: { id: pricing.id, text: pricing.text, token: 'renewed' },
    });
  });

  it('works through the launcher too, and on the only form an inbox has', async () => {
    session.types = ['lead'];
    await visit();
    await wait(3);
    await act(async () => void fireEvent.click(launcher()));
    expect(document.querySelector('.panel .theirs')?.textContent).toContain(
      'Questions about pricing?'
    );
    write('Hello');
    await send();
    expect(created()?.prompt).toMatchObject({ id: pricing.id });
  });

  it('is still possible after the panel was closed without an answer', async () => {
    await visit();
    await wait(3);
    await act(async () => void fireEvent.click(button('Reply')));
    const toggle = document.querySelector('.launcher') as HTMLElement;
    await act(async () => void fireEvent.click(toggle));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => void fireEvent.click(toggle));
    write('Hello again');
    await send();
    expect(created()).toMatchObject({
      body: 'Hello again',
      prompt: { id: pricing.id },
    });
  });

  it('is left out of a message someone writes for another reason', async () => {
    await visit();
    await wait(3);
    await act(async () => void fireEvent.click(launcher()));
    fireEvent.click(button('Back'));
    fireEvent.click(screen.getByRole('button', { name: /^Send us a message/ }));
    expect(document.querySelector('.panel .theirs')).toBeNull();
    write('Something else');
    await send();
    expect(created()).toMatchObject({ body: 'Something else' });
    expect(created()?.prompt).toBeUndefined();
  });
});

describe('an automated message in a conversation', () => {
  it('stands apart, under the team’s name, and the receipt stays below what the customer wrote', async () => {
    const at = (minute: number) =>
      new Date(Date.UTC(2026, 11, 1, 8, minute)).toISOString();
    const message = (id: string, body: string, minute: number) => ({
      id,
      author: 'contact',
      name: 'Ada',
      own: true,
      automated: false,
      body,
      createdAt: at(minute),
    });
    const automated = {
      author: 'system',
      name: null,
      own: false,
      automated: true,
    };
    const conversation = {
      id: 'c1',
      reference: 'DG-1000',
      subject: 'What about 50 people?',
      type: 'question',
      kind: 'chat',
      status: 'open',
      own: true,
      unread: false,
      lastMessageAt: at(1),
      agentSeenAt: at(30),
    };
    session.conversations = [conversation];
    session.prompts = [];
    thread = {
      conversation,
      messages: [
        { ...message('m0', pricing.text, 0), ...automated },
        message('m1', 'What about 50 people?', 0),
        { ...message('m2', 'We answer within a day.', 1), ...automated },
      ],
      attachments: [
        {
          id: 'f1',
          messageId: null,
          filename: 'seats.pdf',
          contentType: 'application/pdf',
          size: 10,
        },
      ],
    };
    history.replaceState(null, '', '/?helpdesk=c1');
    await visit({ inline: true });
    await act(
      async () =>
        void fireEvent.click(await screen.findByText('What about 50 people?'))
    );
    await screen.findByText('We answer within a day.');
    const rows = [...document.querySelectorAll('.msgs > *')].map(
      row => `${row.className}: ${row.textContent}`
    );
    expect(rows).toEqual([
      expect.stringMatching(/^day: /),
      expect.stringMatching(
        /^msg-row theirs: Questions about pricing\? Ask us\.Acme · Automated message · /
      ),
      expect.stringMatching(
        /^msg-row mine: What about 50 people\?seats\.pdf.*You · .* · Seen$/
      ),
      expect.stringMatching(/^notice: /),
      expect.stringMatching(
        /^msg-row theirs: We answer within a day\.Acme · Automated message · /
      ),
    ]);
    // The derived subject is the customer's text, which its own bubble shows.
    expect(document.querySelector('.subject')).toBeNull();
  });
});
