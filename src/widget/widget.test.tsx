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
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { MAX_ATTACHMENTS } from '../service';
import { widgetCss } from './styles';
import { type OpenRequest, Widget } from './widget';

// jsdom has no layout, so nothing can scroll.
Element.prototype.scrollIntoView = () => {};

type Call = { url: string; method: string; body: unknown };

/** The ticket form through Home's "Submit a ticket", with the type picked in it. */
async function ticketType(name: RegExp) {
  fireEvent.click(
    await screen.findByRole('button', {
      name: /^(Submit a ticket|Ticket erfassen)$/,
    })
  );
  await waitFor(() => expect(document.querySelector('form.form')).toBeTruthy());
  // With one ticket type on offer, the form has nothing to choose.
  const pill = screen.queryByRole('radio', {
    name: /bug/i.test(name.source)
      ? /^(Bug|Fehler)$/
      : /^(Feature|Funktionswunsch)$/,
  });
  if (pill) fireEvent.click(pill);
  return document.querySelector('form.form') as HTMLElement;
}

function mockApi(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const key = Object.keys(routes)
        .filter(k => url.includes(k))
        .sort((a, b) => b.length - a.length)[0];
      return new Response(JSON.stringify(key ? routes[key] : {}), {
        status: 200,
      });
    })
  );
  return calls;
}

const session = {
  identified: true,
  name: 'Ada',
  email: 'ada@example.test',
  orgs: [{ id: 'org-a', name: 'Org A' }],
  types: ['question', 'bug', 'feature', 'lead'],
  help: false,
  uploads: true,
  team: [{ name: 'Angelo', initials: 'AD' }],
  inbox: null,
  conversations: [],
};

// Posting answers with the new conversation; the widget then opens and polls it.
const posted = {
  'widget/conversations/': {
    conversation: { id: 'c1', reference: 'DG-1000' },
  },
  'widget/conversations/c1/': {
    conversation: {
      id: 'c1',
      reference: 'DG-1000',
      subject: null,
      type: 'bug',
      status: 'open',
      lastMessageAt: '2026-01-01T00:00:00.000Z',
    },
    messages: [
      {
        id: 'm1',
        author: 'contact',
        name: 'Ada',
        own: true,
        body: 'Broken',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    attachments: [],
  },
};

const ownThread = {
  id: 'c1',
  reference: 'DG-1',
  subject: 'Export broken',
  type: 'bug',
  status: 'open',
  inbox: 'support',
  own: true,
  uploads: true,
  unread: false,
  sharedWithCompany: false,
  lastMessageAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  preview: null,
  lastFromSupport: true,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Widget', () => {
  it('sends a bug report with the context the user kept', async () => {
    const calls = mockApi({
      'widget/session': session,
      ...posted,
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['question', 'bug', 'feature']}
        hostContext={{ control: 'A.5.1' }}
        orgId="org-a"
        errors={() => ['TypeError: x is undefined']}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await ticketType(/Report a bug/));
    fireEvent.change(screen.getByLabelText('Subject (optional)'), {
      target: { value: 'Export broken' },
    });
    const message = screen.getByRole('textbox', { name: 'What happened?' });
    message.innerHTML = 'It <b>fails</b>';
    fireEvent.input(message);
    fireEvent.click(screen.getByText(/details about this page/));
    fireEvent.click(screen.getByRole('checkbox', { name: /Browser/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.some(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )
      ).toBe(true)
    );
    // The widget opens the new thread and loads it; let that land inside the test.
    await screen.findByText('Thank you for reporting this');
    const post = calls.find(
      c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
    );
    if (!post) throw new Error('no conversation was posted');
    expect(post.body).toMatchObject({
      inbox: 'support',
      type: 'bug',
      subject: 'Export broken',
      body: 'It **fails**',
      orgId: 'org-a',
      context: {
        host: { control: 'A.5.1' },
        errors: ['TypeError: x is undefined'],
      },
    });
    expect(
      (post.body as { context: Record<string, unknown> }).context.userAgent
    ).toBeUndefined();
  });

  it('formats the text selected in a new message, a ticket or a reply, and links it to an address typed without https', async () => {
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body && JSON.parse(String(init.body)),
        });
        if (url.includes('widget/session')) {
          return new Response(
            JSON.stringify({ ...session, conversations: [ownThread] })
          );
        }
        return new Response(
          JSON.stringify({
            conversation: ownThread,
            messages: [],
            attachments: [],
          })
        );
      })
    );
    // jsdom has neither editing commands nor layout; this one wraps the selection.
    document.execCommand = (command: string, _?: boolean, value?: string) => {
      const tag = { bold: 'b', createLink: 'a' }[command];
      const range = document.getSelection()?.getRangeAt(0);
      if (!tag || !range) return false;
      const wrapper = document.createElement(tag);
      if (value) wrapper.setAttribute('href', value);
      range.surroundContents(wrapper);
      return true;
    };
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 40, 20);
    onTestFinished(() => {
      Reflect.deleteProperty(document, 'execCommand');
      Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    const toolbar = () => screen.queryByRole('toolbar', { name: 'Formatting' });
    const write = (box: HTMLElement, text: string) => {
      box.focus();
      box.textContent = text;
      fireEvent.input(box);
    };
    const select = (box: HTMLElement, from: number, to: number) => {
      const text = box.lastChild as Text;
      document.getSelection()?.setBaseAndExtent(text, from, text, to);
      fireEvent(document, new Event('selectionchange'));
    };

    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Send us a message' })
    );
    const message = document.querySelector('.rt-input') as HTMLElement;
    write(message, 'Read this');
    expect(toolbar()).toBeNull();
    select(message, 5, 9);
    expect(
      [...(toolbar()?.querySelectorAll('button') ?? [])].map(b =>
        b.getAttribute('aria-label')
      )
    ).toEqual(['Bold', 'Italic', 'Bulleted list', 'Numbered list', 'Link']);
    select(message, 5, 5);
    expect(toolbar()).toBeNull();
    select(message, 5, 9);
    // Only the toolbar closes; the panel and the text stay.
    fireEvent.keyDown(message, { key: 'Escape' });
    expect(toolbar()).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await ticketType(/Report a bug/);
    const report = screen.getByRole('textbox', { name: 'What happened?' });
    write(report, 'Export fails');
    expect(toolbar()).toBeNull();
    select(report, 7, 12);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(report.innerHTML).toBe('Export <b>fails</b>');

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Export broken'));
    const reply = await screen.findByRole('textbox', {
      name: 'Write a reply…',
    });
    write(reply, 'See the docs');
    select(reply, 8, 12);
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    const address = screen.getByRole('textbox', { name: 'Link address' });
    expect(document.activeElement).toBe(address);
    fireEvent.change(address, { target: { value: 'acme.test/docs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByRole('textbox', { name: 'Link address' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(
        calls.find(c => c.method === 'POST' && c.url.endsWith('messages/'))
          ?.body
      ).toMatchObject({ body: 'See the [docs](https://acme.test/docs)' })
    );
  });

  it('sends a pasted three-line trace as a code block', async () => {
    const calls = mockApi({
      'widget/session': session,
      ...posted,
    });
    // jsdom has no editing commands; this one only appends, as at the end.
    document.execCommand = (command: string, _?: boolean, html?: string) => {
      if (command !== 'insertHTML' || !html) return false;
      screen
        .getByRole('textbox', { name: 'What happened?' })
        .insertAdjacentHTML('beforeend', html);
      return true;
    };
    onTestFinished(() => {
      Reflect.deleteProperty(document, 'execCommand');
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['question', 'bug']}
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await ticketType(/Report a bug/));
    const message = screen.getByRole('textbox', { name: 'What happened?' });
    const trace =
      'TypeError: <b>x</b> is undefined\n    at render (app.js:10:5)\n    at main (app.js:2:1)';
    fireEvent.paste(message, {
      clipboardData: {
        items: [],
        getData: (type: string) => (type === 'text/plain' ? trace : ''),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.find(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )?.body
      ).toMatchObject({ body: `\`\`\`\n${trace}\n\`\`\`` })
    );
    // The widget opens the new thread and loads it; let that land inside the test.
    await screen.findByText('Thank you for reporting this');
  });

  it('keeps the formatting of a rich paste whose text is indented', async () => {
    const calls = mockApi({
      'widget/session': session,
      ...posted,
    });
    // jsdom has no editing commands; this one only appends, as at the end.
    document.execCommand = (command: string, _?: boolean, html?: string) => {
      if (command !== 'insertHTML' || !html) return false;
      screen
        .getByRole('textbox', { name: 'What happened?' })
        .insertAdjacentHTML('beforeend', html);
      return true;
    };
    onTestFinished(() => {
      Reflect.deleteProperty(document, 'execCommand');
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['question', 'bug']}
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await ticketType(/Report a bug/));
    const message = screen.getByRole('textbox', { name: 'What happened?' });
    const trace = 'Plan:\n    ◦ export\n    ◦ import';
    const html = '<p><b>Plan:</b></p><ul><li>export</li><li>import</li></ul>';
    fireEvent.paste(message, {
      clipboardData: {
        items: [],
        getData: (type: string) => (type === 'text/plain' ? trace : html),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.find(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )?.body
      ).toMatchObject({ body: '**Plan:**\n\n- export\n- import' })
    );
    // The widget opens the new thread and loads it; let that land inside the test.
    await screen.findByText('Thank you for reporting this');
  });

  it('shows each captured page error and sends only the ones left ticked', async () => {
    const calls = mockApi({
      'widget/session': session,
      ...posted,
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['bug']}
        errors={() => ['TypeError: private token abc', 'ReferenceError: y']}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    message.innerHTML = 'Broken';
    fireEvent.input(message);
    fireEvent.click(screen.getByText(/details about this page/));
    fireEvent.click(
      screen.getByRole('checkbox', { name: /TypeError: private token abc/ })
    );
    expect(
      screen.getByRole('checkbox', { name: /ReferenceError: y/ })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.some(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )
      ).toBe(true)
    );
    // The widget opens the new thread and loads it; let that land inside the test.
    await screen.findByText('Thank you for reporting this');
    const post = calls.find(
      c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
    );
    if (!post) throw new Error('no conversation was posted');
    expect(
      (post.body as { context: { errors?: string[] } }).context.errors
    ).toEqual(['ReferenceError: y']);
  });

  it('shows "Seen" under the customer’s last message once an agent has opened it, and only then', async () => {
    const sent = '2026-01-01T10:00:00.000Z';
    const thread = (agentSeenAt: string | null) => ({
      'widget/session': { ...session, conversations: [ownThread] },
      'widget/conversations/c1/': {
        conversation: {
          id: 'c1',
          reference: 'DG-1',
          subject: 'Export broken',
          type: 'bug',
          status: 'open',
          agentSeenAt,
        },
        messages: [
          {
            id: 'm1',
            author: 'agent',
            name: 'Angelo',
            own: false,
            body: 'Which browser?',
            createdAt: '2026-01-01T09:00:00.000Z',
          },
          {
            id: 'm2',
            author: 'contact',
            name: 'Ada',
            own: true,
            body: 'Firefox',
            createdAt: sent,
          },
        ],
        attachments: [],
      },
    });
    const open = async () => {
      render(
        <Widget
          api="/api/support"
          inbox="support"
          locale="en"
          errors={() => []}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
      fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
      fireEvent.click(await screen.findByText('Export broken'));
      await screen.findByText('Firefox');
    };

    mockApi(thread('2026-01-01T09:30:00.000Z'));
    await open();
    expect(screen.queryByText('Seen')).toBeNull();
    cleanup();

    mockApi(thread(sent));
    await open();
    expect(await screen.findByText('Seen')).toBeTruthy();
  });

  it('opens inline on the customer’s conversations, with no launcher and nothing to close', async () => {
    mockApi({
      'widget/session': { ...session, conversations: [ownThread] },
      ...posted,
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
        inline
      />
    );
    const page = await screen.findByRole('region');
    expect(await within(page).findByText('Export broken')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open support' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close support' })).toBeNull();
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(within(page).getByText('Export broken'));
    await within(page).findByText('Broken');
    fireEvent.click(within(page).getByRole('button', { name: 'Back' }));
    expect(await within(page).findByText('Export broken')).toBeTruthy();
  });

  it('shows where a labelled link goes in a colleague’s message, not in one’s own', async () => {
    mockApi({
      'widget/session': {
        ...session,
        conversations: [
          {
            id: 'c1',
            reference: 'DG-1',
            subject: 'Shared thread',
            type: 'question',
            status: 'open',
            inbox: 'support',
            own: false,
            unread: false,
            sharedWithCompany: true,
            lastMessageAt: new Date().toISOString(),
            createdAt: new Date().toISOString(),
            preview: null,
            lastFromSupport: false,
          },
        ],
      },
      'widget/conversations/c1/': {
        conversation: {
          id: 'c1',
          reference: 'DG-1',
          subject: 'Shared thread',
          type: 'question',
          status: 'open',
        },
        messages: [
          {
            id: 'm1',
            author: 'contact',
            name: 'Bob',
            own: false,
            body: '[Audit report](https://evil.example/r)',
            createdAt: new Date().toISOString(),
          },
          {
            id: 'm2',
            author: 'contact',
            name: 'Ada',
            own: true,
            body: '[My notes](https://docs.example/n)',
            createdAt: new Date().toISOString(),
          },
        ],
        attachments: [],
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Shared thread'));
    expect(
      (await screen.findByText('Audit report')).parentElement?.textContent
    ).toContain('(evil.example)');
    expect(
      screen.getByText('My notes').parentElement?.textContent
    ).not.toContain('docs.example');
  });

  it('shows a code block in a reply with a button to copy it', async () => {
    mockApi({
      'widget/session': { ...session, conversations: [ownThread] },
      'widget/conversations/c1/': {
        conversation: {
          id: 'c1',
          reference: 'DG-1',
          subject: 'Export broken',
          type: 'bug',
          status: 'open',
        },
        messages: [
          {
            id: 'm1',
            author: 'agent',
            name: 'Angelo',
            own: false,
            body: 'Run this:\n```\nnpm run export -- --since <date>\n```',
            createdAt: new Date().toISOString(),
          },
        ],
        attachments: [],
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="de"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Support/ }));
    fireEvent.click(
      await screen.findByRole('button', { name: /^Nachrichten/ })
    );
    fireEvent.click(await screen.findByText('Export broken'));
    const copy = await screen.findByRole('button', { name: 'Code kopieren' });
    expect(copy.closest('.code')?.querySelector('pre')?.textContent).toBe(
      'npm run export -- --since <date>'
    );
  });

  it('says so when the session fails to load, and recovers on retry', async () => {
    let up = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        up
          ? new Response(JSON.stringify(session))
          : new Response(JSON.stringify({ error: 'Internal error' }), {
              status: 500,
            })
      )
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));

    expect((await screen.findByRole('alert')).textContent).toContain(
      'This could not be loaded.'
    );

    up = true;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await ticketType(/Report a bug/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cancels a link with Escape without closing the panel or losing the draft', async () => {
    mockApi({ 'widget/session': session });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['question', 'bug', 'feature']}
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await ticketType(/Report a bug/));
    fireEvent.change(screen.getByLabelText('Subject (optional)'), {
      target: { value: 'Export broken' },
    });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'What happened?' }), {
      key: 'k',
      metaKey: true,
    });

    fireEvent.keyDown(
      await screen.findByRole('textbox', { name: 'Link address' }),
      {
        key: 'Escape',
      }
    );

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(
      (screen.getByLabelText('Subject (optional)') as HTMLInputElement).value
    ).toBe('Export broken');
  });

  it('retries only the failed upload, never the conversation', async () => {
    const calls: Call[] = [];
    let failUpload = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method ?? 'GET', body: undefined });
        if (url.includes('widget/session')) {
          return new Response(JSON.stringify(session));
        }
        if (url.endsWith('widget/conversations/')) {
          return new Response(
            JSON.stringify({ conversation: { id: 'c1', reference: 'DG-1' } })
          );
        }
        if (url.endsWith('widget/conversations/c1/')) {
          return new Response(
            JSON.stringify({
              conversation: {
                id: 'c1',
                reference: 'DG-1',
                subject: null,
                type: 'bug',
                status: 'open',
              },
              messages: [],
              attachments: [],
            })
          );
        }
        if (url.endsWith('/attachments/')) {
          if (failUpload) {
            failUpload = false;
            return new Response('{}', { status: 500 });
          }
          return new Response(
            JSON.stringify({
              id: 'f1',
              upload: { url: 'https://s3.test', fields: {} },
            })
          );
        }
        return new Response('{}');
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['question', 'bug', 'feature']}
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await ticketType(/Report a bug/));
    const message = screen.getByRole('textbox', { name: 'What happened?' });
    message.innerHTML = 'Export fails';
    fireEvent.input(message);
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(['x'], 'log.txt', { type: 'text/plain' })],
      },
    });
    const send = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const conversationPosts = () =>
      calls.filter(
        c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
      );

    send();
    await waitFor(() =>
      expect(calls.some(c => c.url.endsWith('/attachments/'))).toBe(true)
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Send message' })
          .hasAttribute('disabled')
      ).toBe(false)
    );
    expect(screen.getByRole('alert').textContent).toBe(
      'Your message was sent, but the attachments could not be uploaded. Please try again.'
    );
    expect(message.getAttribute('contenteditable')).toBe('false');
    send();

    await waitFor(() =>
      expect(calls.some(c => c.url.includes('/attachments/f1/complete'))).toBe(
        true
      )
    );
    expect(conversationPosts()).toHaveLength(1);
  });

  it('lets a file that failed to upload be removed from a sent single-form message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.endsWith('/attachments/')) {
          return new Response('{}', { status: 413 });
        }
        const body = url.includes('widget/session')
          ? session
          : url.endsWith('widget/conversations/')
            ? posted['widget/conversations/']
            : posted['widget/conversations/c1/'];
        return new Response(JSON.stringify(body));
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['lead']}
        errors={() => []}
      />
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    await waitFor(() =>
      expect(document.querySelector('.rt-input')).toBeTruthy()
    );
    const message = document.querySelector('.rt-input') as HTMLElement;
    message.innerHTML = 'A quote, please';
    fireEvent.input(message);
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['x'], 'big.txt', { type: 'text/plain' })] },
    });
    const send = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    send();
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /attachments could not be uploaded/
    );

    const remove = screen.getByRole('button', { name: /^Remove/ });
    expect(remove.matches(':disabled')).toBe(false);
    fireEvent.click(remove);
    send();
    expect(await screen.findByText('Broken')).toBeTruthy();
  });

  it('opens a single-type widget with the message field focused', async () => {
    mockApi({
      'widget/session': { ...session, identified: false, orgs: [] },
    });
    render(
      <Widget
        api="/api/support"
        inbox="sales"
        locale="en"
        types={['lead']}
        errors={() => []}
      />
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));

    const message = await screen.findByRole('textbox', {
      name: 'What can we help you with?',
    });
    await waitFor(() => expect(document.activeElement).toBe(message));
  });

  it('asks an anonymous visitor for an email and offers only the configured types', async () => {
    mockApi({
      'widget/session': { ...session, identified: false, orgs: [] },
    });
    render(
      <Widget
        api="/api/support"
        inbox="sales"
        locale="de"
        types={['lead']}
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Support öffnen' }));
    expect(
      await screen.findByLabelText('Geschäftliche E-Mail-Adresse')
    ).toBeTruthy();
    expect(screen.getByText('Mit uns sprechen')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Fehler melden/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zurück' })).toBeNull();
  });

  it('keeps one visitor per API, so a second helpdesk on the page cannot replace it', async () => {
    // Node's own localStorage shadows jsdom's and needs a file to exist.
    vi.stubGlobal('localStorage', sessionStorage);
    onTestFinished(() => sessionStorage.clear());
    localStorage.setItem('helpdesk-visitor', 'v'.repeat(43));
    const fetch = vi.fn(async (url: string, init?: RequestInit) =>
      Response.json(
        url.includes('widget/session')
          ? { ...session, identified: false, orgs: [] }
          : init?.method === 'POST'
            ? {
                conversation: { id: 'c1', reference: 'DG-1000' },
                visitorToken: 'n'.repeat(43),
              }
            : { conversation: ownThread, messages: [], attachments: [] },
        { status: init?.method === 'POST' ? 201 : 200 }
      )
    );
    vi.stubGlobal('fetch', fetch);
    render(
      <Widget
        api="/demo/api/"
        inbox="sales"
        locale="en"
        types={['lead']}
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.change(await screen.findByLabelText('Work email'), {
      target: { value: 'ada@example.test' },
    });
    const message = screen.getByRole('textbox', {
      name: 'What can we help you with?',
    });
    message.innerHTML = 'Pricing?';
    fireEvent.input(message);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(localStorage.getItem('helpdesk-visitor:/demo/api')).toBe(
        'n'.repeat(43)
      )
    );
    expect(localStorage.getItem('helpdesk-visitor')).toBe('v'.repeat(43));
    const [, first] = fetch.mock.calls[0] ?? [];
    expect(new Headers(first?.headers).get('x-helpdesk-visitor')).toBe(
      'v'.repeat(43)
    );
  });

  it('names the one person who answers, and the team once there are more', async () => {
    mockApi({ 'widget/session': session });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    expect(
      await screen.findByText(/^Angelo answers you personally/)
    ).toBeTruthy();
    cleanup();

    mockApi({
      'widget/session': {
        ...session,
        team: [
          { name: 'Angelo', initials: 'AD' },
          { name: 'Mia', initials: 'MB' },
        ],
        teamName: 'The devguard team',
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    expect(
      await screen.findByText(/^The devguard team answers you personally/)
    ).toBeTruthy();
  });

  it('loads the session in its own locale', async () => {
    const twoAgents = [
      { name: 'Angelo', initials: 'AD' },
      { name: 'Mia', initials: 'MB' },
    ];
    mockApi({
      'widget/session': { ...session, team: twoAgents, teamName: 'The team' },
      'widget/session/?inbox=support&locale=de': {
        ...session,
        team: twoAgents,
        teamName: 'Das Team',
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="de"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Support öffnen' }));
    expect(
      await screen.findByText(/^Das Team antwortet Ihnen persönlich/)
    ).toBeTruthy();
  });

  it.each([
    ['a desktop browser', true, {}, ['Attach file', 'Capture screenshot']],
    ['a phone, which cannot capture', true, undefined, ['Attach file']],
    ['an inbox without uploads', false, {}, []],
  ])(
    'offers a bug report the right upload controls in %s',
    async (_, uploads, getDisplayMedia, offered) => {
      vi.stubGlobal('navigator', {
        ...navigator,
        userAgent: navigator.userAgent,
        mediaDevices: getDisplayMedia && { getDisplayMedia },
      });
      mockApi({ 'widget/session': { ...session, uploads } });
      render(
        <Widget
          api="/api/support"
          inbox="support"
          locale="en"
          types={['bug']}
          errors={() => []}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
      await screen.findByRole('textbox', { name: 'What happened?' });
      expect(
        screen
          .queryAllByRole('button', {
            name: /^(Capture screenshot|Attach file)$/,
          })
          .map(button => button.getAttribute('aria-label'))
      ).toEqual(offered);
    }
  );

  it('says when the team is back while everyone is away', async () => {
    mockApi({
      'widget/session': { ...session, awayUntil: '2026-10-02T21:59:59.000Z' },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    expect(
      await screen.findByText(/^Angelo is away until .+ You will hear back by/)
    ).toBeTruthy();
  });

  it('says when a closed inbox opens again, in the visitor’s time zone', async () => {
    const zone = process.env.TZ;
    process.env.TZ = 'Europe/Zurich';
    // Saturday 24 October; the clocks go back overnight.
    vi.useFakeTimers({
      now: new Date('2026-10-24T12:00:00Z'),
      toFake: ['Date'],
    });
    onTestFinished(() => {
      process.env.TZ = zone;
      vi.useRealTimers();
    });
    mockApi({
      'widget/session': {
        ...session,
        awayUntil: '2026-10-26T07:00:00.000Z',
        nextOpening: '2026-10-26T07:00:00.000Z',
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    expect(
      await screen.findByText(
        'Angelo is back on Monday at 08:00 CET and replies to your message then.'
      )
    ).toBeTruthy();
  });

  it('dates an opening more than a few days off', async () => {
    const zone = process.env.TZ;
    process.env.TZ = 'Europe/Zurich';
    vi.useFakeTimers({
      now: new Date('2026-10-24T12:00:00Z'),
      toFake: ['Date'],
    });
    onTestFinished(() => {
      process.env.TZ = zone;
      vi.useRealTimers();
    });
    mockApi({
      'widget/session': {
        ...session,
        team: [],
        awayUntil: '2026-11-02T22:59:59.000Z',
        nextOpening: '2026-11-03T07:00:00.000Z',
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="de"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /support/i }));
    expect(
      await screen.findByText(
        'Wir sind am Dienstag, 3. November um 08:00 MEZ wieder da und antworten Ihnen dann.'
      )
    ).toBeTruthy();
  });

  it('attaches a file dropped on an open thread and sends it with the reply', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('https://s3.test/')) return new Response(null);
        if (url.includes('widget/session')) {
          return new Response(
            JSON.stringify({ ...session, conversations: [ownThread] })
          );
        }
        if (init?.method === 'POST' && url.endsWith('/attachments/')) {
          const { filename } = JSON.parse(String(init.body));
          return filename === 'huge.png'
            ? new Response('{"error":"File too large"}', { status: 413 })
            : new Response(
                '{"id":"f1","upload":{"url":"https://s3.test/up","fields":{}}}',
                { status: 201 }
              );
        }
        if (init?.method === 'POST' && url.endsWith('/messages/')) {
          sent.push(JSON.parse(String(init.body)));
          return new Response('{"id":"m2"}', { status: 201 });
        }
        if (url.endsWith('widget/conversations/c1/')) {
          return new Response(
            JSON.stringify({
              conversation: ownThread,
              messages: [
                {
                  id: 'm1',
                  author: 'agent',
                  name: 'Angelo',
                  own: false,
                  body: 'Can you send a screenshot?',
                  createdAt: '2026-01-01T00:00:00.000Z',
                },
              ],
              attachments: [],
            })
          );
        }
        return new Response(JSON.stringify({ ok: true }));
      })
    );
    const { createObjectURL, revokeObjectURL } = URL;
    Object.assign(URL, {
      createObjectURL: () => 'blob:shot',
      revokeObjectURL: () => {},
    });
    onTestFinished(() => {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Export broken'));
    const message = await screen.findByText('Can you send a screenshot?');
    expect(screen.getByRole('button', { name: 'Attach file' })).toBeTruthy();
    const drop = (name: string) =>
      fireEvent.drop(message, {
        dataTransfer: {
          types: ['Files'],
          files: [new File(['x'], name, { type: 'image/png' })],
        },
      });

    drop('huge.png');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /^The file could not be attached\./
    );
    expect(screen.queryByAltText('huge.png')).toBeNull();

    drop('shot.png');
    const thumb = (await screen.findByAltText('shot.png')).closest('.thumb');
    await waitFor(() => expect(thumb?.getAttribute('aria-busy')).toBe('false'));
    const reply = screen.getByRole('textbox', { name: 'Write a reply…' });
    reply.innerHTML = 'Here it is';
    fireEvent.input(reply);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(sent).toEqual([{ body: 'Here it is', attachments: ['f1'] }])
    );
    await waitFor(() => expect(screen.queryByAltText('shot.png')).toBeNull());

    drop('only.png');
    const only = (await screen.findByAltText('only.png')).closest('.thumb');
    await waitFor(() => expect(only?.getAttribute('aria-busy')).toBe('false'));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(sent[1]).toEqual({ body: '', attachments: ['f1'] })
    );
  });

  it('takes an image dropped on a new message, and says so of a file it cannot take', async () => {
    const calls = mockApi({
      'widget/session': session,
      ...posted,
      '/attachments/': {
        id: 'f1',
        upload: { url: 'https://s3.test/up', fields: {} },
      },
    });
    const { createObjectURL } = URL;
    Object.assign(URL, { createObjectURL: () => 'blob:shot' });
    onTestFinished(() => {
      Object.assign(URL, { createObjectURL });
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Send us a message' })
    );
    await waitFor(() =>
      expect(document.querySelector('form.form')).toBeTruthy()
    );
    const form = document.querySelector('form.form') as HTMLElement;
    const drop = (name: string, type: string) =>
      fireEvent.drop(form, {
        dataTransfer: {
          types: ['Files'],
          files: [new File(['x'], name, { type })],
        },
      });

    drop('archive.zip', 'application/zip');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /^The file could not be attached\./
    );
    drop('shot.png', 'image/png');
    expect(await screen.findByAltText('shot.png')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    const box = within(form).getByRole('textbox');
    box.innerHTML = 'See the picture';
    fireEvent.input(box);
    fireEvent.submit(form);
    await waitFor(() =>
      expect(
        calls
          .filter(c => c.method === 'POST' && c.url.endsWith('/attachments/'))
          .map(c => c.body)
      ).toEqual([{ filename: 'shot.png', contentType: 'image/png', size: 1 }])
    );
  });

  it('offers Attach file on a new chat message', async () => {
    mockApi({ 'widget/session': session });
    const { createObjectURL } = URL;
    Object.assign(URL, { createObjectURL: () => 'blob:picked' });
    onTestFinished(() => {
      Object.assign(URL, { createObjectURL });
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Send us a message' })
    );
    await screen.findByRole('button', { name: 'Attach file' });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['x'], 'picked.png', { type: 'image/png' })] },
    });
    expect(await screen.findByAltText('picked.png')).toBeTruthy();
  });

  it('keeps a new message to the files the server takes, and takes none while sending', async () => {
    mockApi({ 'widget/session': session });
    const { createObjectURL } = URL;
    Object.assign(URL, { createObjectURL: () => 'blob:picked' });
    onTestFinished(() => {
      Object.assign(URL, { createObjectURL });
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Send us a message' })
    );
    await screen.findByRole('button', { name: 'Attach file' });
    const pick = (count: number) =>
      fireEvent.change(document.querySelector('input[type="file"]')!, {
        target: {
          files: Array.from(
            { length: count },
            (_, i) => new File(['x'], `${i}.png`, { type: 'image/png' })
          ),
        },
      });
    const form = document.querySelector('form.form') as HTMLElement;

    pick(MAX_ATTACHMENTS + 1);
    expect(within(form).getAllByRole('img')).toHaveLength(MAX_ATTACHMENTS);
    expect(screen.getByRole('alert').textContent).toBe(
      `A message can carry up to ${MAX_ATTACHMENTS} files.`
    );

    fireEvent.click(screen.getAllByRole('button', { name: /^Remove/ })[0]!);
    expect(within(form).getAllByRole('img')).toHaveLength(MAX_ATTACHMENTS - 1);
    expect(screen.queryByRole('alert')).toBeNull();

    const box = within(form).getByRole('textbox');
    box.innerHTML = 'See the pictures';
    fireEvent.input(box);
    fireEvent.submit(form);
    expect(within(form).getByRole('status').textContent).toBe('Sending…');
    expect(
      within(form)
        .getByRole('button', { name: 'Send message' })
        .hasAttribute('disabled')
    ).toBe(true);
    pick(1);
    expect(within(form).getAllByRole('img')).toHaveLength(MAX_ATTACHMENTS - 1);
  });

  it('lets the author mark a thread resolved and says so when that fails', async () => {
    const summary = ownThread;
    let status = 'open';
    let failPatch = true;
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('widget/session')) {
          return new Response(
            JSON.stringify({
              ...session,
              conversations: [{ ...summary, status }],
            })
          );
        }
        if (url.endsWith('widget/conversations/c1/')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            if (failPatch) {
              return new Response(JSON.stringify({ error: 'down' }), {
                status: 500,
              });
            }
            status = 'resolved';
            return new Response(JSON.stringify({ ok: true }));
          }
          return new Response(
            JSON.stringify({
              conversation: { ...summary, status },
              messages: [
                {
                  id: 'm1',
                  author: 'agent',
                  name: 'Angelo',
                  own: false,
                  body: 'Fixed on our side.',
                  createdAt: '2026-01-01T00:00:00.000Z',
                },
              ],
              attachments: [],
            })
          );
        }
        return new Response(JSON.stringify({ ok: true }));
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Export broken'));
    await screen.findByText('With our team');

    fireEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not mark this resolved. Try again.'
    );
    expect(screen.getByText('With our team')).toBeTruthy();

    failPatch = false;
    fireEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }));
    await screen.findByText('Resolved');
    expect(screen.queryByRole('button', { name: 'Mark as resolved' })).toBe(
      null
    );
    expect(screen.queryByRole('alert')).toBe(null);
    expect(patches).toEqual([{ status: 'resolved' }, { status: 'resolved' }]);
    expect(document.querySelector('.strip')?.textContent).toBe('Resolved');
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Write a reply…' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    const card = (await screen.findByText('Export broken')).closest('button');
    expect(card?.textContent).toContain('Resolved');
  });

  it('offers to try again when the widget fails to load, and loads it on retry', async () => {
    let down = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) =>
        down
          ? new Response('{}', { status: 500 })
          : new Response(
              JSON.stringify(
                String(input).includes('widget/session') ? session : {}
              )
            )
      )
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toContain('This could not be loaded.');
    down = false;
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await ticketType(/Report a bug/)).toBeTruthy();
    expect(screen.queryByText('This could not be loaded.')).toBeNull();
  });

  it('asks the author to rate a resolved thread, once', async () => {
    const summary = { ...ownThread, status: 'resolved' };
    let rating: string | null = null;
    const ratings: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('widget/session')) {
          return new Response(
            JSON.stringify({ ...session, conversations: [summary] })
          );
        }
        if (url.endsWith('widget/conversations/c1/rating/')) {
          const body = JSON.parse(String(init?.body));
          ratings.push(body);
          rating = body.rating;
          return new Response(JSON.stringify({ ok: true }));
        }
        if (url.endsWith('widget/conversations/c1/')) {
          return new Response(
            JSON.stringify({
              conversation: { ...summary, rating },
              messages: [],
              attachments: [],
            })
          );
        }
        return new Response(JSON.stringify({ ok: true }));
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Export broken'));

    expect(await screen.findByText('How did we do?')).toBeTruthy();
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Anything to add? (optional)' }),
      { target: { value: 'Quick fix' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Good' }));
    await screen.findByText('Thanks for your feedback.');
    expect(screen.queryByText('How did we do?')).toBe(null);
    expect(ratings).toEqual([{ rating: 'good', comment: 'Quick fix' }]);
  });

  it('offers no resolve button on a teammate’s shared thread', async () => {
    const summary = {
      ...ownThread,
      subject: 'Shared thread',
      own: false,
      sharedWithCompany: true,
    };
    mockApi({
      'widget/session': { ...session, conversations: [summary] },
      'widget/conversations/c1/': {
        conversation: summary,
        messages: [
          {
            id: 'm1',
            author: 'agent',
            name: 'Angelo',
            own: false,
            body: 'Looking into it.',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        attachments: [],
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Shared thread'));
    await screen.findByText('Looking into it.');
    expect(screen.queryByRole('button', { name: 'Mark as resolved' })).toBe(
      null
    );
  });

  it('shows an agent what waits in the inbox, with a link to it', async () => {
    mockApi({
      'widget/session': {
        ...session,
        agent: { waiting: 3, url: 'https://app.test/support/conversations/' },
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /3 conversations waiting/ })
    );
    expect(
      (await screen.findByRole('link', { name: /Open inbox/ })).getAttribute(
        'href'
      )
    ).toBe('https://app.test/support/conversations/');
  });

  it('keeps one height through home, a message and a ticket', async () => {
    mockApi({ 'widget/session': { ...session, conversations: [ownThread] } });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    const panel = await screen.findByRole('dialog');
    await screen.findByRole('button', { name: 'Send us a message' });
    expect(panel.hasAttribute('data-fit')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Send us a message' }));
    expect(panel.hasAttribute('data-fit')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit a ticket' }));
    expect(panel.hasAttribute('data-fit')).toBe(false);
  });

  it('keeps Tab inside the full-screen sheet on phones', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 480px)',
      addEventListener() {},
      removeEventListener() {},
    }));
    mockApi({ 'widget/session': session });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    const panel = await screen.findByRole('dialog');
    await screen.findByRole('button', { name: 'Submit a ticket' });
    const focusable = [
      ...panel.querySelectorAll<HTMLElement>('button, [href], input'),
    ].filter(el => !el.hasAttribute('disabled'));
    const last = focusable.at(-1) as HTMLElement;
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(focusable[0]);
    fireEvent.keyDown(focusable[0] as HTMLElement, {
      key: 'Tab',
      shiftKey: true,
    });
    expect(document.activeElement).toBe(last);
  });

  it('keeps the form fields from shrinking, through the display: contents fieldset', () => {
    expect(widgetCss).toMatch(/\.sent-fields \{ display: contents; \}/);
    expect(widgetCss).toMatch(/\.sent-fields > \*[^{]*\{ flex-shrink: 0; \}/);
  });

  it('uses the focus colour for focus rings only', () => {
    const rules = widgetCss.match(/[^{};]+\{[^{}]*var\(--s-focus\)[^{}]*\}/g);
    expect(rules?.length).toBeGreaterThan(0);
    for (const rule of rules ?? []) {
      expect(rule.slice(0, rule.indexOf('{'))).toMatch(/:focus/);
    }
  });

  it('reloads the session when the host signs in or out after mount', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string, init?: RequestInit) => {
        const signedIn = new Headers(init?.headers).has('x-helpdesk-identity');
        return new Response(
          JSON.stringify(
            signedIn ? session : { ...session, identified: false, orgs: [] }
          ),
          { status: 200 }
        );
      })
    );
    const widget = (identityToken?: string) => (
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['question']}
        identityToken={identityToken}
        errors={() => []}
      />
    );
    const { rerender } = render(widget());
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    expect(await screen.findByLabelText('Work email')).toBeTruthy();

    rerender(widget('signed-token'));
    await waitFor(() =>
      expect(screen.queryByLabelText('Work email')).toBeNull()
    );

    rerender(widget());
    expect(await screen.findByLabelText('Work email')).toBeTruthy();
  });

  it('keeps what the customer typed when the host refreshes the token for the same person', async () => {
    const tokenFor = (sub: string, exp: number) =>
      `h.${btoa(JSON.stringify({ sub, exp })).replace(/=+$/, '')}.s`;
    const fetch = vi.fn(
      async () => new Response(JSON.stringify(session), { status: 200 })
    );
    vi.stubGlobal('fetch', fetch);
    const widget = (identityToken: string) => (
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['bug']}
        identityToken={identityToken}
        errors={() => []}
      />
    );
    const { rerender } = render(widget(tokenFor('u1', 1)));
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    const body = await screen.findByRole('textbox', { name: 'What happened?' });
    body.innerHTML = 'The export hangs';
    fireEvent.input(body);
    const calls = fetch.mock.calls.length;

    rerender(widget(tokenFor('u1', 2)));
    expect(
      screen.getByRole('textbox', { name: 'What happened?' }).textContent
    ).toBe('The export hangs');
    expect(fetch.mock.calls.length).toBe(calls);
  });

  it('leaves an open thread for the list when the host switches to another person', async () => {
    const tokenFor = (sub: string) =>
      `h.${btoa(JSON.stringify({ sub, exp: 1 })).replace(/=+$/, '')}.s`;
    mockApi({
      'widget/session': { ...session, conversations: [ownThread] },
      ...posted,
    });
    const widget = (identityToken: string) => (
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        identityToken={identityToken}
        errors={() => []}
        inline
      />
    );
    const { rerender } = render(widget(tokenFor('u1')));
    const page = await screen.findByRole('region');
    fireEvent.click(await within(page).findByText('Export broken'));
    await within(page).findByText('Broken');

    rerender(widget(tokenFor('u2')));
    expect(await within(page).findByText('Export broken')).toBeTruthy();
    expect(within(page).queryByText('Broken')).toBeNull();
  });

  it('offers to write in when the person switched to has no conversations', async () => {
    const tokenFor = (sub: string) =>
      `h.${btoa(JSON.stringify({ sub, exp: 1 })).replace(/=+$/, '')}.s`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const token = new Headers(init?.headers).get('x-helpdesk-identity');
        const body = String(input).includes('widget/session')
          ? {
              ...session,
              conversations: token === tokenFor('u1') ? [ownThread] : [],
            }
          : posted['widget/conversations/c1/'];
        return new Response(JSON.stringify(body), { status: 200 });
      })
    );
    const widget = (identityToken: string) => (
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        identityToken={identityToken}
        errors={() => []}
        inline
      />
    );
    const { rerender } = render(widget(tokenFor('u1')));
    const page = await screen.findByRole('region');
    fireEvent.click(await within(page).findByText('Export broken'));
    await within(page).findByText('Broken');

    rerender(widget(tokenFor('u2')));
    expect(
      await within(page).findByRole('button', { name: 'New message' })
    ).toBeTruthy();
    expect(within(page).getByText('No conversations yet')).toBeTruthy();
    expect(within(page).queryByText('Export broken')).toBeNull();
  });
});

describe('opened by the host', () => {
  afterEach(cleanup);
  const widget = (openRequest?: OpenRequest) => (
    <Widget
      api="/api/support"
      inbox="support"
      locale="en"
      errors={() => []}
      openRequest={openRequest}
    />
  );

  it('opens on the form the host asks for, with focus in it', async () => {
    mockApi({ 'widget/session': session });
    const { rerender } = render(widget());
    expect(
      screen.queryByRole('textbox', { name: 'What happened?' })
    ).toBeNull();
    rerender(widget({ type: 'bug' }));
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    expect(screen.getByRole('dialog', { name: 'Report a bug' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(message));
  });

  it('opens on its first view when the inbox does not offer the type', async () => {
    mockApi({ 'widget/session': session });
    render(widget({ type: 'refund' }));
    expect(
      await screen.findByRole('button', { name: 'Submit a ticket' })
    ).toBeTruthy();
    expect(
      screen.queryByRole('textbox', { name: 'What happened?' })
    ).toBeNull();
  });

  it('keeps a draft when the host opens the panel again without naming another form', async () => {
    mockApi({ 'widget/session': session });
    const { rerender } = render(widget({ type: 'bug' }));
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    message.innerHTML = 'my long draft';
    fireEvent.input(message);
    rerender(widget({}));
    rerender(widget({ type: 'refund' }));
    await act(async () => {});
    expect(
      screen.getByRole('textbox', { name: 'What happened?' }).textContent
    ).toBe('my long draft');
  });

  it('starts the form with the subject and message the host gives', async () => {
    mockApi({ 'widget/session': session });
    render(
      widget({
        type: 'bug',
        subject: 'The broken button threw',
        message: 'I pressed it and the page threw an error.',
      })
    );
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    await waitFor(() =>
      expect(message.textContent).toBe(
        'I pressed it and the page threw an error.'
      )
    );
    expect(
      screen.getByRole<HTMLInputElement>('textbox', { name: /Subject/ }).value
    ).toBe('The broken button threw');
  });

  it('starts the only form of a one-type inbox when the host names no type', async () => {
    mockApi({ 'widget/session': session });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['bug']}
        errors={() => []}
        openRequest={{ message: 'Export failed.' }}
      />
    );
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    await waitFor(() => expect(message.textContent).toBe('Export failed.'));
  });

  it('fills the open form of a one-type inbox when the host names no type', async () => {
    mockApi({ 'widget/session': session });
    const oneType = (openRequest: OpenRequest) => (
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['bug']}
        errors={() => []}
        openRequest={openRequest}
      />
    );
    const { rerender } = render(oneType({}));
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    rerender(oneType({ message: 'Later text.' }));
    await waitFor(() => expect(message.textContent).toBe('Later text.'));
  });

  it('opens another form named by the host with its text, not the old draft', async () => {
    mockApi({ 'widget/session': session });
    const { rerender } = render(widget({ type: 'question' }));
    const question = await screen.findByRole('textbox', { name: 'Message' });
    question.innerHTML = 'question draft';
    fireEvent.input(question);
    rerender(widget({ type: 'bug', message: 'The button threw.' }));
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    await waitFor(() => expect(message.textContent).toBe('The button threw.'));
  });

  it('fills an empty form that is already open, and leaves a draft alone', async () => {
    mockApi({ 'widget/session': session });
    const { rerender } = render(widget({ type: 'bug' }));
    const message = await screen.findByRole('textbox', {
      name: 'What happened?',
    });
    rerender(widget({ type: 'bug', message: 'First text.' }));
    await waitFor(() => expect(message.textContent).toBe('First text.'));
    message.innerHTML = 'my own words';
    fireEvent.input(message);
    rerender(widget({ type: 'bug', message: 'Second text.' }));
    await act(async () => {});
    expect(
      screen.getByRole('textbox', { name: 'What happened?' }).textContent
    ).toBe('my own words');
  });

  it('asks the qualifying question in English when the host left the language out', async () => {
    mockApi({
      'widget/session': {
        ...session,
        inbox: {
          title: null,
          replyPromise: null,
          privacyUrl: null,
          bookingUrl: null,
          qualify: {
            label: { en: 'How many seats?' },
            options: [{ value: 'few', label: { en: 'Under ten' } }],
          },
        },
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="de"
        types={['question', 'bug']}
        errors={() => []}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Support öffnen' }));
    fireEvent.click(await ticketType(/Fehler melden/));

    expect(await screen.findByText('How many seats?')).toBeTruthy();
    expect(screen.getByLabelText('Under ten')).toBeTruthy();
  });
});

describe('home, messages and help', () => {
  afterEach(() => localStorage.clear());
  const widget = () => (
    <Widget api="/api/support" inbox="support" locale="en" errors={() => []} />
  );
  const opened = async () => {
    render(widget());
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    return screen.findByRole('dialog');
  };

  it('greets by first name and offers both ways to write, the search only with docs behind it', async () => {
    mockApi({ 'widget/session': { ...session, name: 'Ada Lovelace' } });
    const panel = await opened();

    expect(
      await within(panel).findByText('Hi Ada, how can we help?')
    ).toBeTruthy();
    expect(
      within(panel).getByRole('button', { name: 'Send us a message' })
    ).toBeTruthy();
    expect(
      within(panel).getByRole('button', { name: 'Submit a ticket' })
    ).toBeTruthy();
    expect(within(panel).queryByRole('searchbox')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Help' })).toBeNull();
    expect(within(panel).queryByText('Recent messages')).toBeNull();
  });

  it('greets under the inbox title with the reply promise, and keeps Close', async () => {
    mockApi({
      'widget/session': {
        ...session,
        inbox: {
          title: { en: 'Harbor support' },
          replyPromise: { en: 'We answer within a few hours.' },
          privacyUrl: null,
          bookingUrl: null,
          qualify: null,
        },
      },
    });
    const panel = await opened();

    await within(panel).findByText('Hi Ada, how can we help?');
    expect(within(panel).getAllByText('Harbor support')).toHaveLength(1);
    expect(
      within(panel).getAllByText('We answer within a few hours.')
    ).toHaveLength(1);
    fireEvent.click(
      within(panel).getByRole('button', { name: 'Close support' })
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists the two latest conversations, newest first, with a way to all of them', async () => {
    mockApi({
      'widget/session': {
        ...session,
        conversations: [
          ownThread,
          {
            ...ownThread,
            id: 'c2',
            subject: 'Billing question',
            kind: 'chat',
            unread: true,
            lastMessageAt: '2026-01-02T00:00:00.000Z',
          },
          {
            ...ownThread,
            id: 'c3',
            subject: 'An older one',
            lastMessageAt: '2020-01-01T00:00:00.000Z',
          },
        ],
      },
    });
    const panel = await opened();

    const recent = await within(panel).findAllByRole('listitem');
    expect(recent.map(item => item.textContent)).toEqual([
      expect.stringMatching(/^Billing question.*unread$/),
      expect.stringMatching(/^Export broken/),
    ]);
    fireEvent.click(within(panel).getByRole('button', { name: 'View all' }));
    expect(
      within(panel).getByRole('button', { name: /^Messages/ })
    ).toHaveProperty('ariaCurrent', 'page');
  });

  it('sends a message as a chat, without a subject', async () => {
    const calls = mockApi({ 'widget/session': session, ...posted });
    const panel = await opened();
    fireEvent.click(
      await within(panel).findByRole('button', { name: 'Send us a message' })
    );
    expect(within(panel).queryByLabelText('Subject (optional)')).toBeNull();
    const message = within(panel).getByRole('textbox', { name: 'Message' });
    message.textContent = 'Can I move an app?';
    fireEvent.input(message);
    fireEvent.click(
      within(panel).getByRole('button', { name: 'Send message' })
    );

    await waitFor(() =>
      expect(
        calls.find(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )?.body
      ).toMatchObject({
        type: 'question',
        kind: 'chat',
        body: 'Can I move an app?',
      })
    );
  });

  it('lets the customer pick a priority the inbox offers, named as the host names it', async () => {
    const calls = mockApi({
      'widget/session': {
        ...session,
        priorityLabels: { urgent: { en: 'P1' }, high: { en: 'P2' } },
        inbox: {
          title: null,
          replyPromise: null,
          privacyUrl: null,
          bookingUrl: null,
          qualify: null,
          priorities: [
            { value: 'high', description: { en: 'A key function is down' } },
            { value: 'urgent', description: { en: 'Everything is down' } },
          ],
        },
      },
      ...posted,
    });
    await opened();
    fireEvent.click(await ticketType(/Report a bug/));
    const p1 = screen.getByRole('radio', { name: /P1/ });
    expect(screen.getByText('Everything is down')).toBeTruthy();
    fireEvent.click(p1);
    const message = screen.getByRole('textbox', { name: 'What happened?' });
    message.textContent = 'Nothing loads';
    fireEvent.input(message);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.find(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )?.body
      ).toMatchObject({ type: 'bug', priority: 'urgent' })
    );
  });

  it('asks for a score from 1 to 5 on the five-point scale', async () => {
    const summary = { ...ownThread, status: 'resolved' };
    const ratings: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('widget/session')) {
          return new Response(
            JSON.stringify({
              ...session,
              ratingScale: 5,
              conversations: [summary],
            })
          );
        }
        if (url.endsWith('widget/conversations/c1/rating/')) {
          ratings.push(JSON.parse(String(init?.body)));
          return new Response(JSON.stringify({ ok: true }));
        }
        if (url.endsWith('widget/conversations/c1/')) {
          return new Response(
            JSON.stringify({
              conversation: {
                ...summary,
                rating: ratings.length ? 'good' : null,
              },
              messages: [],
              attachments: [],
            })
          );
        }
        return new Response(JSON.stringify({ ok: true }));
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Export broken'));

    expect(await screen.findByText('How did we do?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Good' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '4 of 5' }));
    await screen.findByText('Thanks for your feedback.');
    expect(ratings).toEqual([{ score: 4, comment: '' }]);
  });

  describe('in a conversation', () => {
    const said = (
      id: string,
      own: boolean,
      body: string,
      createdAt: string,
      name = own ? 'Ada' : 'Rowan'
    ) => ({
      id,
      author: own ? 'contact' : 'agent',
      name,
      own,
      body,
      createdAt,
    });
    const openThread = async (width?: { inline: boolean }) => {
      mockApi({
        'widget/session': { ...session, conversations: [ownThread] },
        'widget/conversations/c1/': {
          conversation: ownThread,
          messages: [
            said('m1', true, 'The export is **empty**', '2026-01-01T10:00:00Z'),
            said('m2', true, 'Export of May, that is', '2026-01-01T10:01:00Z'),
            said(
              'm3',
              false,
              'Which [guide](https://docs.test/a)?',
              '2026-01-01T10:02:00Z'
            ),
            said(
              'm4',
              false,
              'A new export is out (v1.2)',
              '2026-01-02T10:00:00Z'
            ),
          ],
          attachments: [{ id: 'f1', messageId: 'm2', filename: 'may.csv' }],
        },
      });
      render(
        <Widget
          api="/api/support"
          inbox="support"
          locale="en"
          errors={() => []}
          {...width}
        />
      );
      if (!width) {
        fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
        fireEvent.click(
          await screen.findByRole('button', { name: /^Messages/ })
        );
      }
      fireEvent.click(await screen.findByText('Export broken'));
      await screen.findByText('Export of May, that is');
    };
    const menuItem = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'More options' }));
      return screen.queryByRole('button', { name });
    };

    it('keeps the header to one row, without the reply promise', async () => {
      const promise = 'Angelo answers you';
      await openThread();
      const head = document.querySelector('.head') as HTMLElement;
      expect(head.textContent).toContain(ownThread.reference);
      expect(head.textContent).not.toContain(promise);
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(head.textContent).toContain(promise);
    });

    it('says who wrote and when once, outside the bubble, under messages sent together', async () => {
      await openThread();
      const rows = Array.from(document.querySelectorAll('.msg-row')).map(
        row => row.querySelector(':scope > .msg-meta')?.textContent ?? null
      );
      expect(rows).toEqual([
        null,
        expect.stringMatching(/^You · /),
        expect.stringMatching(/^Rowan · /),
        expect.stringMatching(/^Rowan · /),
      ]);
      expect(document.querySelector('.msg .msg-meta')).toBeNull();
      expect(document.querySelectorAll('.day')).toHaveLength(2);
    });

    it('searches the messages and file names, newest match first, and Escape ends only the search', async () => {
      await openThread();
      fireEvent.click(menuItem('Search conversation') as HTMLElement);
      const field = screen.getByRole('searchbox', {
        name: 'Search conversation',
      });
      expect(document.activeElement).toBe(field);
      const hit = () => document.querySelector('[data-hit]')?.textContent;

      fireEvent.change(field, { target: { value: 'EXPORT' } });
      expect(screen.getByText('3 of 3')).toBeTruthy();
      expect(hit()).toContain('A new export is out');
      expect(
        Array.from(document.querySelectorAll('mark')).map(m => m.textContent)
      ).toEqual(['export', 'Export', 'export']);

      fireEvent.keyDown(field, { key: 'Enter' });
      expect(screen.getByText('2 of 3')).toBeTruthy();
      expect(hit()).toContain('Export of May');
      fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
      fireEvent.click(screen.getByRole('button', { name: 'Next match' }));
      expect(screen.getByText('1 of 3')).toBeTruthy();

      fireEvent.change(field, { target: { value: 'may.csv' } });
      expect(screen.getByText('1 of 1')).toBeTruthy();
      fireEvent.change(field, { target: { value: 'is empty' } });
      expect(
        Array.from(document.querySelectorAll('[data-hit] mark')).map(
          m => m.textContent
        )
      ).toEqual(['is ', 'empty']);
      expect(document.querySelector('[data-hit] strong')?.textContent).toBe(
        'empty'
      );
      fireEvent.change(field, { target: { value: '(v1.' } });
      expect(hit()).toContain('A new export is out');
      fireEvent.change(field, { target: { value: 'exp.rt' } });
      expect(screen.getByText('No matches')).toBeTruthy();

      fireEvent.keyDown(field, { key: 'Escape' });
      expect(screen.queryByRole('searchbox')).toBeNull();
      expect(document.querySelector('mark')).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'More options' })
      );
    });

    it('downloads the conversation as text, with links spelled out and files named', async () => {
      const files: { name: string; blob: Blob }[] = [];
      const create = vi
        .spyOn(URL, 'createObjectURL')
        .mockImplementation(blob => {
          files.push({ name: '', blob: blob as Blob });
          return 'blob:transcript';
        });
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(function (this: HTMLAnchorElement) {
          const file = files.at(-1);
          if (file) file.name = this.download;
        });
      try {
        await openThread();
        fireEvent.click(menuItem('Download transcript') as HTMLElement);
        await waitFor(() => expect(files[0]?.name).toMatch(/\.txt$/));
        const text = await new Promise<string>(resolve => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.readAsText(files[0]?.blob as Blob);
        });
        expect(files[0]?.name).toBe(`${ownThread.reference}.txt`);
        expect(text).toContain(`${ownThread.reference} · Export broken`);
        expect(text).toMatch(/Ada · .*2026.*\nThe export is empty\n/);
        expect(text).toContain('Export of May, that is\n[may.csv]');
        expect(text).toContain('Which guide (https://docs.test/a)?');
      } finally {
        create.mockRestore();
        click.mockRestore();
      }
    });

    it('grows the window for a conversation, and not on a page, where there is no window', async () => {
      await openThread();
      const panel = () => document.querySelector('.panel') as HTMLElement;
      fireEvent.click(menuItem('Expand window') as HTMLElement);
      expect(panel().hasAttribute('data-expanded')).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      expect(panel().hasAttribute('data-expanded')).toBe(false);
      fireEvent.click(await screen.findByText('Export broken'));
      expect(panel().hasAttribute('data-expanded')).toBe(true);
      fireEvent.click(menuItem('Shrink window') as HTMLElement);
      expect(panel().hasAttribute('data-expanded')).toBe(false);

      cleanup();
      await openThread({ inline: true });
      expect(menuItem('Expand window')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Download transcript' })
      ).toBeTruthy();
    });

    it('closes the menu, not the panel, on Escape and on a click elsewhere', async () => {
      await openThread();
      const item = menuItem('Search conversation') as HTMLElement;
      fireEvent.keyDown(item, { key: 'Escape' });
      expect(
        screen.queryByRole('button', { name: 'Search conversation' })
      ).toBeNull();
      expect(screen.getByRole('dialog')).toBeTruthy();
      menuItem('Search conversation');
      fireEvent.mouseDown(document.querySelector('.msgs') as HTMLElement);
      expect(
        screen.queryByRole('button', { name: 'Search conversation' })
      ).toBeNull();
    });
  });

  it('puts a picked emoji where the caret was, and neither Enter nor Escape in the picker reaches the message', async () => {
    localStorage.removeItem('helpdesk-emoji');
    const calls = mockApi({ 'widget/session': session, ...posted });
    // jsdom has no editing commands; this one inserts at the selection.
    document.execCommand = (command: string, _?: boolean, text?: string) => {
      if (command !== 'insertText' || !text) return false;
      document
        .getSelection()
        ?.getRangeAt(0)
        .insertNode(document.createTextNode(text));
      return true;
    };
    onTestFinished(() => {
      Reflect.deleteProperty(document, 'execCommand');
      localStorage.removeItem('helpdesk-emoji');
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(
      await screen.findByRole('button', { name: /^Send us a message/ })
    );
    const message = document.querySelector('.rt-input') as HTMLElement;
    message.focus();
    message.textContent = 'Great work';
    fireEvent.input(message);
    document.getSelection()?.collapse(message.firstChild, 5);
    // jsdom moves the caret without the event a browser sends with it.
    fireEvent(document, new Event('selectionchange'));

    const button = screen.getByRole('button', { name: 'Add emoji' });
    fireEvent.click(button);
    const field = screen.getByRole('searchbox', { name: 'Search emoji' });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'nothing like it' } });
    expect(screen.getByText('No matches')).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.change(field, { target: { value: 'rocket' } });
    // An event the picker let through would submit the form it sits in.
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false);
    expect(message.textContent).toBe('Great🚀 work');
    expect(document.activeElement).toBe(message);
    expect(screen.queryByRole('searchbox')).toBeNull();

    fireEvent.click(button);
    const first = document.querySelector('.emoji-grid button');
    expect(first?.textContent).toBe('🚀');
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first as Element, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('😀');
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(calls.filter(c => c.url.endsWith('conversations/'))).toEqual([]);
  });

  describe('a link to a conversation', () => {
    const id = '0d9c4a52-6f0e-4d57-9a55-0c2f6a1b7e11';
    const linked = { ...ownThread, id, reference: 'DG-7' };
    const thread = {
      conversation: linked,
      messages: [
        {
          id: 'm1',
          author: 'contact',
          name: 'Ada',
          own: true,
          body: 'The linked one',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      attachments: [],
    };
    const visit = (address: string) => {
      history.replaceState(null, '', address);
      onTestFinished(() => history.replaceState(null, '', '/'));
    };
    const show = (identityToken?: string) => (
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        identityToken={identityToken}
        errors={() => []}
      />
    );
    const denied = (agent?: { waiting: number; url: string }) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) =>
          String(input).includes(id)
            ? new Response('{"error":"Not found"}', { status: 404 })
            : new Response(JSON.stringify({ ...session, agent }))
        )
      );

    it('is copied from the reference, without what else the address holds, and opens the conversation', async () => {
      let clipboard = '';
      vi.stubGlobal('navigator', {
        ...navigator,
        language: 'en',
        clipboard: {
          writeText: async (text: string) => {
            clipboard = text;
          },
        },
      });
      // Not in the list: that holds the latest conversations only.
      mockApi({
        'widget/session': session,
        [`widget/conversations/${id}/`]: thread,
      });
      visit(`/orders/7?token=secret&helpdesk=${id}#top`);
      render(show());
      expect(await screen.findByText('The linked one')).toBeTruthy();

      fireEvent.click(await screen.findByRole('link', { name: 'DG-7' }));
      expect(await screen.findByText('Link copied')).toBeTruthy();
      expect(clipboard).toBe(`${location.origin}/orders/7?helpdesk=${id}`);
    });

    it('takes focus into the phone sheet before the conversation has loaded', async () => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(max-width: 480px)',
        addEventListener() {},
        removeEventListener() {},
      }));
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise(() => {}))
      );
      visit(`/?helpdesk=${id}`);
      render(show());
      const sheet = await screen.findByRole('dialog');
      expect(sheet.contains(document.activeElement)).toBe(true);
      fireEvent.keyDown(document.activeElement as Element, {
        key: 'Tab',
        shiftKey: true,
      });
      expect(document.activeElement).toBe(
        [...sheet.querySelectorAll('button')].at(-1)
      );
    });

    it('lets its owner share a conversation the list no longer holds', async () => {
      let shared = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
          if (!String(input).endsWith(`widget/conversations/${id}/`)) {
            return new Response(JSON.stringify(session));
          }
          if (init?.method === 'PATCH') {
            shared = JSON.parse(String(init.body)).sharedWithCompany;
          }
          return new Response(
            JSON.stringify({
              ...thread,
              conversation: { ...linked, sharedWithCompany: shared },
            })
          );
        })
      );
      visit(`/?helpdesk=${id}`);
      render(show());
      fireEvent.click(
        await screen.findByRole('button', { name: 'More options' })
      );
      const control = () => screen.getByRole<HTMLInputElement>('switch');
      expect(control().checked).toBe(false);
      fireEvent.click(control());
      await waitFor(() => expect(control().checked).toBe(true));
      expect(shared).toBe(true);
    });

    it('drops a transcript still loading when another person signs in', async () => {
      const saved = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValue('blob:transcript');
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});
      onTestFinished(() => {
        saved.mockRestore();
        click.mockRestore();
      });
      let hold = false;
      let release = () => {};
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) => {
          if (!String(input).includes(id)) {
            return new Response(JSON.stringify(session));
          }
          if (hold) {
            hold = false;
            await new Promise<void>(resolve => {
              release = resolve;
            });
          }
          return new Response(JSON.stringify(thread));
        })
      );
      const as = (sub: string) => show(`x.${btoa(JSON.stringify({ sub }))}.x`);
      visit(`/?helpdesk=${id}`);
      const { rerender } = render(as('ada'));
      const download = async () => {
        const item = { name: 'Download transcript' };
        if (!screen.queryByRole('button', item)) {
          fireEvent.click(
            await screen.findByRole('button', { name: 'More options' })
          );
        }
        fireEvent.click(screen.getByRole('button', item));
      };
      await screen.findByText('The linked one');
      hold = true;
      await download();
      rerender(as('bea'));
      await act(async () => release());
      expect(saved).not.toHaveBeenCalled();

      await screen.findByText('The linked one');
      await download();
      await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    });

    it('leaves the widget closed for an address that names no conversation', () => {
      mockApi({ 'widget/session': session });
      visit('/?helpdesk=open');
      render(show());
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('stays open for a customer whose sign-in arrives after the page', async () => {
      mockApi({
        'widget/session': { ...session, conversations: [linked] },
        [`widget/conversations/${id}/`]: thread,
      });
      visit(`/?helpdesk=${id}`);
      const { rerender } = render(show());
      rerender(show(`x.${btoa('{"sub":"ada"}')}.x`));
      expect(await screen.findByText('The linked one')).toBeTruthy();
    });

    it('says so when the account may not read it, and sends an agent to the inbox', async () => {
      denied();
      visit(`/?helpdesk=${id}`);
      render(show());
      expect(
        await screen.findByText(
          'This conversation is not available to this account.'
        )
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'More options' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'Open inbox' })).toBeNull();

      cleanup();
      denied({ waiting: 0, url: 'https://app.test/helpdesk/conversations/' });
      render(show());
      expect(
        (await screen.findByRole('link', { name: 'Open inbox' })).getAttribute(
          'href'
        )
      ).toBe(`https://app.test/helpdesk/conversations/${id}/`);
    });
  });

  describe('a conversation the customer was added to or removed from', () => {
    const id = '0d9c4a52-6f0e-4d57-9a55-0c2f6a1b7e11';
    const TOKEN = 'helpdesk-visitor:/api/support';
    const CODE = '482913';
    const thread = {
      conversation: { ...ownThread, id, own: false },
      messages: [
        {
          id: 'm1',
          author: 'contact',
          name: 'Ada',
          own: false,
          body: 'The contract question',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      attachments: [],
    };
    const visitor = { ...session, identified: false, orgs: [], email: null };

    /** A server that knows who may read the conversation: `readers` holds their visitor tokens. */
    function server({
      base = visitor as Record<string, unknown>,
      readers = [] as string[],
      invitation = 'signed',
      refusal = 404,
      locked = 'nobody',
    } = {}) {
      const calls: (Call & { token: string | null })[] = [];
      const allowed = new Set(readers);
      const state = { open: false, confirms: true };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
          const path = String(input).replace('/api/support/widget/', '');
          const body = init?.body ? JSON.parse(String(init.body)) : undefined;
          const token = new Headers(init?.headers).get('x-helpdesk-visitor');
          calls.push({ url: path, method: init?.method ?? 'GET', body, token });
          const answer = (status: number, data: unknown = { error: 'No' }) =>
            new Response(JSON.stringify(data), { status });
          const reads = state.open || allowed.has(token ?? '');
          if (path.startsWith('session')) {
            return answer(200, {
              ...base,
              conversations: reads
                ? [thread.conversation]
                : token === locked
                  ? [{ ...thread.conversation, locked: true }]
                  : [],
            });
          }
          if (path === 'invitation/') {
            return body.conversation === id && body.invitation === invitation
              ? answer(200, { visitorToken: 'invited', inbox: 'sales' })
              : answer(refusal);
          }
          if (path === 'code/confirm/') {
            if (body.inbox !== 'sales' || body.code !== CODE)
              return answer(400);
            if (state.confirms && token) allowed.add(token);
            return answer(200, { ok: true });
          }
          if (path.startsWith(`conversations/${id}/`)) {
            return reads
              ? answer(200, thread)
              : answer(404, token === locked ? { code: 'locked' } : {});
          }
          return answer(200, {});
        })
      );
      const to = (path: string) => calls.filter(c => c.url === path);
      return { calls, to, allowed, state };
    }
    const visit = (address: string) => {
      history.replaceState({ router: 7 }, '', address);
      onTestFinished(() => {
        history.replaceState(null, '', '/');
        localStorage.clear();
      });
    };
    const show = () =>
      render(
        <Widget
          api="/api/support"
          inbox="support"
          locale="en"
          errors={() => []}
        />
      );
    const LINK = `/help?a=b%20c&helpdesk=${id}&helpdesk-invite=signed#top`;
    const here = () => location.pathname + location.search + location.hash;
    const enter = async (code: string) => {
      fireEvent.change(await screen.findByLabelText('Six-digit code'), {
        target: { value: code },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    };

    it('asks someone invited for a code only once they want one, then opens the conversation', async () => {
      const { to, calls } = server();
      visit(LINK);
      show();
      const heading = await screen.findByText(
        'Our team added you to a conversation'
      );
      await waitFor(() => expect(document.activeElement).toBe(heading));
      expect(calls.filter(c => c.method !== 'GET')).toEqual([]);
      expect(localStorage.getItem(TOKEN)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Send a code' }));
      const field = await screen.findByLabelText('Six-digit code');
      await waitFor(() => expect(document.activeElement).toBe(field));
      expect(
        screen.queryByRole('button', { name: 'Change address' })
      ).toBeNull();
      expect(localStorage.getItem(TOKEN)).toBe('invited');
      // A reload while they look for the mail must still find the invitation.
      expect(here()).toBe(LINK);

      await enter('000000');
      expect(await screen.findByText(/That code is not right/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
      expect(await screen.findByText('A new code is on its way.')).toBeTruthy();
      expect(to('code/')).toMatchObject([
        { body: { inbox: 'sales' }, token: 'invited' },
      ]);

      await enter(CODE);
      expect(await screen.findByText('The contract question')).toBeTruthy();
      await waitFor(() =>
        expect(document.activeElement).toBe(
          screen.getByRole('textbox', { name: 'Write a reply…' })
        )
      );
      // They did not ask this, so nobody thanks them for it.
      expect(screen.queryByText(/^Thank you for/)).toBeNull();
      expect(here()).toBe(`/help?a=b%20c&helpdesk=${id}#top`);
      expect(history.state).toEqual({ router: 7 });
      expect(to('invitation/')).toHaveLength(1);
    });

    it('opens it at once for a visitor who can read it, and keeps who they are', async () => {
      const { to } = server({ readers: ['known'] });
      localStorage.setItem(TOKEN, 'known');
      visit(LINK);
      show();
      expect(await screen.findByText('The contract question')).toBeTruthy();
      await waitFor(() => expect(here()).not.toContain('helpdesk-invite'));
      expect(localStorage.getItem(TOKEN)).toBe('known');
      expect(to('invitation/')).toEqual([]);
    });

    it('keeps the visitor of this browser until they ask for the code', async () => {
      server();
      localStorage.setItem(TOKEN, 'someone');
      visit(LINK);
      show();
      const send = await screen.findByRole('button', { name: 'Send a code' });
      expect(localStorage.getItem(TOKEN)).toBe('someone');
      fireEvent.click(send);
      await screen.findByLabelText('Six-digit code');
      expect(localStorage.getItem(TOKEN)).toBe('invited');
    });

    it('takes someone up on it whose own address the conversation is closed to', async () => {
      server({ locked: 'known' });
      localStorage.setItem(TOKEN, 'known');
      visit(LINK);
      show();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Send a code' })
      );
      await enter(CODE);
      expect(await screen.findByText('The contract question')).toBeTruthy();
    });

    it('goes back to why it is closed to them once the link turns out not to work', async () => {
      server({ locked: 'known', invitation: 'another' });
      localStorage.setItem(TOKEN, 'known');
      visit(LINK);
      show();
      expect(
        await screen.findByText('Our team added you to a conversation')
      ).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Send a code' }));
      expect(
        await screen.findByText('This conversation no longer opens here.')
      ).toBeTruthy();
    });

    it('says a link no longer works, and offers to write instead', async () => {
      server({ invitation: 'another' });
      visit(LINK);
      show();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Send a code' })
      );
      const notice = await screen.findByText('This link no longer works.');
      await waitFor(() =>
        expect(document.activeElement?.contains(notice)).toBe(true)
      );
      expect(here()).toBe(`/help?a=b%20c&helpdesk=${id}#top`);
      expect(localStorage.getItem(TOKEN)).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'Send us a message' })
      );
      expect(
        await screen.findByRole('textbox', { name: 'Message' })
      ).toBeTruthy();
    });

    it('keeps the button when a code cannot be sent just now', async () => {
      server({ invitation: 'another', refusal: 429 });
      visit(LINK);
      show();
      const send = await screen.findByRole('button', { name: 'Send a code' });
      fireEvent.click(send);
      expect((await screen.findByRole('alert')).textContent).toMatch(
        /No more codes can be sent/
      );
      expect(screen.getByRole('button', { name: 'Send a code' })).toBeTruthy();
      expect(here()).toBe(LINK);
    });

    it('says so when they were removed again before they entered the code', async () => {
      const { state } = server();
      visit(LINK);
      show();
      fireEvent.click(
        await screen.findByRole('button', { name: 'Send a code' })
      );
      state.confirms = false;
      await enter(CODE);
      expect(
        await screen.findByText('This link no longer works.')
      ).toBeTruthy();
    });

    it('offers no code to someone the host signed in', async () => {
      server({ base: session });
      visit(LINK);
      show();
      expect(
        await screen.findByText(
          'This conversation is not available to this account.'
        )
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send a code' })).toBeNull();
    });

    it('closes a thread the customer was removed from, stops asking for it, and opens it again once they are back', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      onTestFinished(() => void vi.useRealTimers());
      const { to, state } = server({ base: session });
      state.open = true;
      visit(`/?helpdesk=${id}`);
      show();
      const editor = await screen.findByRole('textbox', {
        name: 'Write a reply…',
      });
      editor.focus();
      state.open = false;
      await act(() => vi.advanceTimersByTimeAsync(5000));
      const notice = screen.getByText(
        'This conversation is no longer available.'
      );
      expect(document.activeElement?.contains(notice)).toBe(true);
      expect(screen.queryByText('The contract question')).toBeNull();
      expect(screen.queryByRole('button', { name: 'More options' })).toBeNull();

      const asked = to(`conversations/${id}/`).length;
      await act(() => vi.advanceTimersByTimeAsync(50_000));
      expect(to(`conversations/${id}/`)).toHaveLength(asked);

      state.open = true;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(await screen.findByText('The contract question')).toBeTruthy();
    });

    it('closes the thread when the reply they send is refused because they were removed', async () => {
      const { state } = server({ base: session });
      state.open = true;
      visit(`/?helpdesk=${id}`);
      show();
      const editor = await screen.findByRole('textbox', {
        name: 'Write a reply…',
      });
      editor.innerHTML = 'One more thing';
      fireEvent.input(editor);
      state.open = false;
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      expect(
        await screen.findByText('This conversation is no longer available.')
      ).toBeTruthy();
    });
  });

  describe('a conversation that a merge joined with somebody else’s', () => {
    const id = '0d9c4a52-6f0e-4d57-9a55-0c2f6a1b7e11';
    const target = '1d9c4a52-6f0e-4d57-9a55-0c2f6a1b7e12';
    const EMAIL = 'eve@example.test';
    const message = {
      id: 'm1',
      author: 'contact',
      name: null,
      own: true,
      body: 'Both questions',
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    /** It opens once the address is confirmed: under its own id, or in the conversation it went into. */
    function server({
      verify = true,
      into = null as string | null,
      /** The list shows the one it goes into as well. */
      both = false,
    } = {}) {
      const calls: Call[] = [];
      const state = { confirmed: false, open: false, down: false, into };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
          const path = String(input).replace('/api/support/widget/', '');
          const body = init?.body ? JSON.parse(String(init.body)) : undefined;
          calls.push({ url: path, method: init?.method ?? 'GET', body });
          const answer = (data: unknown, status = 200) =>
            new Response(JSON.stringify(data), { status });
          const reads = state.confirmed || state.open;
          if (path.startsWith('session')) {
            return answer({
              ...session,
              identified: false,
              orgs: [],
              email: EMAIL,
              verify: verify
                ? { confirmed: state.confirmed, pending: false }
                : null,
              conversations: [
                { ...ownThread, id, locked: !reads },
                ...(both
                  ? [{ ...ownThread, id: target, subject: 'Other' }]
                  : []),
              ],
            });
          }
          if (path === 'code/confirm/') {
            state.confirmed = body.code === '482913';
            return answer({}, state.confirmed ? 200 : 400);
          }
          if (path.startsWith(`conversations/${id}/`) && state.down) {
            return answer({ error: 'Down' }, 500);
          }
          if (path.startsWith(`conversations/${id}/`) && !reads) {
            return answer({ error: 'Not found', code: 'locked' }, 404);
          }
          if (path.startsWith(`conversations/${id}/`)) {
            return answer({
              conversation: { ...ownThread, id, mergedInto: state.into },
              messages: state.into
                ? []
                : [
                    message,
                    ...(state.confirmed
                      ? [{ ...message, id: 'm2', own: false, body: 'Theirs' }]
                      : []),
                  ],
              attachments: [],
            });
          }
          if (path.startsWith(`conversations/${target}/`)) {
            return answer({
              conversation: { ...ownThread, id: target, own: false },
              messages: [message],
              attachments: [],
            });
          }
          return answer({});
        })
      );
      render(
        <Widget
          api="/api/support"
          inbox="support"
          locale="en"
          errors={() => []}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
      return { calls, state };
    }
    const openIt = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Messages' }));
      const entry = await screen.findByRole('button', {
        name: /Export broken/,
      });
      fireEvent.click(entry);
      return entry;
    };
    const enter = async () => {
      fireEvent.click(
        await screen.findByRole('button', { name: 'Send a code' })
      );
      fireEvent.change(await screen.findByLabelText('Six-digit code'), {
        target: { value: '482913' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    };

    it('says so in the list, and opens once the visitor confirmed the address', async () => {
      const { calls } = server();
      const entry = await openIt();
      expect(entry.textContent).toContain('Joined with another conversation');
      expect(
        await screen.findByText('Confirm your address to read on')
      ).toBeTruthy();
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(calls.filter(c => c.method !== 'GET')).toEqual([]);
      await enter();
      expect(await screen.findByText('Both questions')).toBeTruthy();
      // The card that held it is gone.
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByRole('textbox'))
      );
      expect(calls.find(c => c.url === 'code/')?.body).toEqual({
        inbox: 'support',
        email: EMAIL,
      });
    });

    it('shows the rest at once when they confirm in a thread from before the merge', async () => {
      const { state } = server();
      state.open = true;
      await openIt();
      expect(await screen.findByText('Both questions')).toBeTruthy();
      await enter();
      expect(await screen.findByText('Theirs')).toBeTruthy();
    });

    it('stays closed when a later look at it fails', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      onTestFinished(() => void vi.useRealTimers());
      const { calls, state } = server();
      state.open = true;
      await openIt();
      expect(await screen.findByText('Both questions')).toBeTruthy();
      state.open = false;
      await act(async () => vi.advanceTimersByTime(5000));
      await screen.findByText('Confirm your address to read on');
      state.down = true;
      const looks = () =>
        calls.filter(c => c.url.startsWith(`conversations/${id}/`)).length;
      const before = looks();
      await enter();
      await waitFor(() => expect(looks()).toBeGreaterThan(before));
      await act(async () => {});
      expect(screen.queryByText('Both questions')).toBeNull();
      state.down = false;
      await act(async () => vi.advanceTimersByTime(5000));
      expect(await screen.findByText('Both questions')).toBeTruthy();
    });

    it('opens by itself once an agent gave them access', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      onTestFinished(() => void vi.useRealTimers());
      const { state } = server();
      await openIt();
      await screen.findByText('Confirm your address to read on');
      state.open = true;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(await screen.findByText('Both questions')).toBeTruthy();
    });

    it('leads to the conversation it went into', async () => {
      server({ into: target });
      await openIt();
      await enter();
      expect(await screen.findByText('Both questions')).toBeTruthy();
      expect(
        screen.getByRole('textbox', { name: 'Write a reply…' })
      ).toBeTruthy();
    });

    it('takes a half-written reply along when it moves while it is open', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      onTestFinished(() => void vi.useRealTimers());
      const { state } = server();
      state.open = true;
      await openIt();
      const editor = await screen.findByRole('textbox', {
        name: 'Write a reply…',
      });
      editor.innerHTML = 'One more thing';
      fireEvent.input(editor);
      state.into = target;
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(
        (await screen.findByRole('textbox', { name: 'Write a reply…' }))
          .textContent
      ).toBe('One more thing');
      expect(screen.getByText('Both questions')).toBeTruthy();
      // The thread it came from is empty, so this is the other one.
      expect(
        screen.queryByRole('button', { name: 'Mark as resolved' })
      ).toBeNull();
    });

    it('keeps what was half-written in either of the two', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      onTestFinished(() => void vi.useRealTimers());
      const { state } = server({ both: true });
      state.open = true;
      const write = async (text: string) => {
        const editor = await screen.findByRole('textbox', {
          name: 'Write a reply…',
        });
        editor.innerHTML = text;
        fireEvent.input(editor);
      };
      fireEvent.click(await screen.findByRole('button', { name: 'Messages' }));
      fireEvent.click(await screen.findByRole('button', { name: /Other/ }));
      await screen.findByText('Both questions');
      await write('In the other');
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      fireEvent.click(
        await screen.findByRole('button', { name: /Export broken/ })
      );
      await write('In this one');
      state.into = target;
      await act(() => vi.advanceTimersByTimeAsync(5000));
      const editor = await screen.findByRole('textbox', {
        name: 'Write a reply…',
      });
      expect(editor.textContent).toContain('In the other');
      expect(editor.textContent).toContain('In this one');
    });

    it('offers to write where no code can be sent', async () => {
      server({ verify: false });
      await openIt();
      expect(
        await screen.findByText('This conversation no longer opens here.')
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Send a code' })).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Send us a message' })
      ).toBeTruthy();
    });
  });

  it('shows each file under its message, and the opening message’s uploads under it', async () => {
    mockApi({
      'widget/session': { ...session, conversations: [ownThread] },
      'widget/conversations/c1/': {
        conversation: ownThread,
        messages: [
          {
            id: 'm1',
            author: 'contact',
            name: 'Ada',
            own: true,
            body: 'Export broken, see the screenshot',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'm2',
            author: 'agent',
            name: 'Angelo',
            own: false,
            body: 'Try this build',
            createdAt: '2026-01-01T01:00:00.000Z',
          },
        ],
        attachments: [
          {
            id: 'f1',
            messageId: null,
            filename: 'shot.png',
            contentType: 'image/png',
          },
          {
            id: 'f2',
            messageId: 'm2',
            filename: 'build.zip',
            contentType: 'application/octet-stream',
          },
          {
            id: 'f3',
            messageId: 'm2',
            filename: 'demo.gif',
            contentType: 'image/gif',
          },
        ],
      },
    });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Messages/ }));
    fireEvent.click(await screen.findByText('Export broken'));
    await screen.findByText('Try this build');
    const files = (text: string) =>
      Array.from(
        (
          screen.getByText(text).closest('.msg') as HTMLElement
        ).querySelectorAll('.msg-files a')
      ).map(a => {
        const image = a.querySelector('img');
        return image
          ? `<img ${image.alt}> ${image.getAttribute('src')}: ${a.getAttribute('href')}`
          : `${a.textContent}: ${a.getAttribute('href')}`;
      });
    expect(files('Export broken, see the screenshot')).toEqual([
      expect.stringMatching(
        /^<img shot\.png> (.*\/widget\/conversations\/c1\/attachments\/f1\/): \1$/
      ),
    ]);
    expect(files('Try this build')).toEqual([
      expect.stringMatching(
        /^build\.zip: .*\/widget\/conversations\/c1\/attachments\/f2\/$/
      ),
      expect.stringMatching(/^<img demo\.gif> (.*\/attachments\/f3\/): \1$/),
    ]);
  });

  it('sends a sales lead the landing page and referrer without their tokens', async () => {
    sessionStorage.clear();
    window.history.replaceState(
      null,
      '',
      '/pricing?token=secret&utm_source=news#access_token=xyz'
    );
    Object.defineProperty(document, 'referrer', {
      configurable: true,
      value: 'https://mail.test/open?session=abc&utm_medium=email',
    });
    onTestFinished(() => {
      sessionStorage.clear();
      window.history.replaceState(null, '', '/');
      Object.defineProperty(document, 'referrer', {
        configurable: true,
        value: '',
      });
    });
    const calls = mockApi({ 'widget/session': session, ...posted });
    render(
      <Widget
        api="/api/support"
        inbox="sales"
        locale="en"
        types={['lead']}
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    const message = await screen.findByRole('textbox', {
      name: 'What can we help you with?',
    });
    message.textContent = 'Pricing for 40 seats';
    fireEvent.input(message);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.find(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )?.body
      ).toMatchObject({
        context: {
          url: `${location.origin}/pricing?utm_source=news`,
          landingPage: `${location.origin}/pricing?utm_source=news`,
          referrer: 'https://mail.test/open?utm_medium=email',
          utm: { utm_source: 'news' },
        },
      })
    );
    const body = JSON.stringify(calls.map(c => c.body));
    expect(body).not.toMatch(/secret|xyz|abc/);
  });

  it('submits a ticket of the type picked', async () => {
    const calls = mockApi({ 'widget/session': session, ...posted });
    await opened();
    fireEvent.click(await ticketType(/Report a bug/));
    fireEvent.change(screen.getByLabelText('Subject (optional)'), {
      target: { value: 'Export broken' },
    });
    const message = screen.getByRole('textbox', { name: 'What happened?' });
    message.textContent = 'It fails';
    fireEvent.input(message);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.find(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )?.body
      ).toMatchObject({ type: 'bug', kind: 'ticket', subject: 'Export broken' })
    );
  });

  it('searches the docs from Home, remembers what was searched, and offers a person when nothing matches', async () => {
    const results = [
      {
        title: 'Deploying',
        url: 'https://docs.test/deploy',
        excerpt: 'How a deploy runs',
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        const body = url.includes('widget/help')
          ? { results: url.includes('q=deploy&') ? results : [] }
          : { ...session, help: true };
        return new Response(JSON.stringify(body), { status: 200 });
      })
    );
    const panel = await opened();
    fireEvent.change(
      await within(panel).findByRole('searchbox', {
        name: 'Search the documentation',
      }),
      { target: { value: 'deploy' } }
    );

    const link = await within(panel).findByRole('link', { name: /Deploying/ });
    expect(link.getAttribute('href')).toBe('https://docs.test/deploy');
    fireEvent.keyDown(within(panel).getByRole('searchbox'), { key: 'Enter' });
    fireEvent.click(within(panel).getByRole('button', { name: /^Home/ }));
    fireEvent.click(
      await within(panel).findByRole('button', { name: 'deploy' })
    );
    expect(
      await within(panel).findByRole('link', { name: /Deploying/ })
    ).toBeTruthy();

    fireEvent.change(within(panel).getByRole('searchbox'), {
      target: { value: 'billing' },
    });
    fireEvent.click(
      await within(panel).findByRole('button', { name: 'Message us' })
    );
    expect(
      within(panel).getByRole('textbox', { name: 'Message' }).textContent
    ).toBe('billing: ');
  });

  it('shows the team typing in the thread', async () => {
    mockApi({
      'widget/session': { ...session, conversations: [ownThread] },
      'widget/conversations/c1/': {
        ...posted['widget/conversations/c1/'],
        conversation: {
          ...posted['widget/conversations/c1/'].conversation,
          typing: true,
        },
      },
    });
    const panel = await opened();
    fireEvent.click(
      await within(panel).findByRole('button', { name: /Export broken/ })
    );

    expect(await within(panel).findByText('Angelo is typing…')).toBeTruthy();
  });

  it('tells the team the customer is writing a reply, at most every few seconds', async () => {
    const calls = mockApi({
      'widget/session': { ...session, conversations: [ownThread] },
      ...posted,
    });
    const panel = await opened();
    fireEvent.click(
      await within(panel).findByRole('button', { name: /Export broken/ })
    );
    const reply = await within(panel).findByRole('textbox', {
      name: 'Write a reply…',
    });
    const type = (text: string) => {
      reply.innerHTML = text;
      fireEvent.input(reply);
    };

    type('Hello');
    type('Hello there');
    type('');

    await waitFor(() =>
      expect(
        calls.filter(c => c.url.includes('widget/conversations/c1/typing'))
      ).toEqual([expect.objectContaining({ method: 'POST', body: {} })])
    );
  });

  it('reloads an open thread when the stream says it changed, and the list only for more than typing', async () => {
    const encoder = new TextEncoder();
    let push: (text: string) => void = () => {};
    let threadLoads = 0;
    let sessionLoads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.includes('widget/events')) {
          return new Response(
            new ReadableStream({
              start(controller) {
                push = text => controller.enqueue(encoder.encode(text));
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } }
          );
        }
        if (url.includes('widget/conversations/c1/seen')) {
          return new Response('{}', { status: 200 });
        }
        if (url.includes('widget/conversations/c1')) {
          threadLoads += 1;
          return new Response(
            JSON.stringify(posted['widget/conversations/c1/'])
          );
        }
        if (url.includes('widget/session')) sessionLoads += 1;
        return new Response(
          JSON.stringify({
            ...session,
            realtime: true,
            conversations: [ownThread],
          })
        );
      })
    );
    const panel = await opened();
    fireEvent.click(
      await within(panel).findByRole('button', { name: /Export broken/ })
    );
    await within(panel).findByText('Broken');
    // On the page, on opening the panel, and once the thread counts as seen.
    await waitFor(() => expect(sessionLoads).toBe(3));
    const before = threadLoads;
    const sessions = sessionLoads;

    await act(async () => {
      push(
        `event: change\ndata: ${JSON.stringify({ conversationId: 'c1', kind: 'typing' })}\n\n`
      );
    });
    await waitFor(() => expect(threadLoads).toBe(before + 1));
    expect(sessionLoads).toBe(sessions);

    await act(async () => {
      push(
        `event: change\ndata: ${JSON.stringify({ conversationId: 'c1', kind: 'message' })}\n\n`
      );
    });

    await waitFor(() => expect(threadLoads).toBe(before + 2));
    await waitFor(() => expect(sessionLoads).toBe(sessions + 1));
  });
});

describe('submitting a ticket', () => {
  it('opens straight on the form, the category picked in it, and keeps what was written when it changes', async () => {
    const calls = mockApi({ 'widget/session': session, ...posted });
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Submit a ticket' })
    );

    expect(screen.getByRole('group', { name: 'Category' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Bug' })).toHaveProperty(
      'checked',
      true
    );
    fireEvent.change(screen.getByLabelText('Subject (optional)'), {
      target: { value: 'Dark mode' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Feature' }));
    expect(
      (screen.getByLabelText('Subject (optional)') as HTMLInputElement).value
    ).toBe('Dark mode');
    const message = screen.getByRole('textbox', { name: 'Message' });
    message.textContent = 'Please add a dark theme';
    fireEvent.input(message);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() =>
      expect(
        calls.find(
          c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
        )?.body
      ).toMatchObject({ type: 'feature', kind: 'ticket', subject: 'Dark mode' })
    );
  });
});

describe('bot protection', () => {
  const visitor = { ...session, identified: false, orgs: [] };
  const writeLead = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    fireEvent.change(await screen.findByLabelText('Work email'), {
      target: { value: 'ada@example.test' },
    });
    const message = screen.getByRole('textbox', {
      name: 'What can we help you with?',
    });
    message.innerHTML = 'Pricing?';
    fireEvent.input(message);
  };
  const posts = (calls: Call[]) =>
    calls.filter(
      c => c.method === 'POST' && c.url.endsWith('widget/conversations/')
    );

  it('sends the token the form was opened with, and a fresh one when it was refused', async () => {
    let issued = 0;
    let refuse = true;
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method: init?.method ?? 'GET', body });
        if (url.includes('widget/session'))
          return Response.json({ ...visitor, captcha: null });
        if (url.includes('widget/form'))
          return Response.json({ token: `t${++issued}`, minSeconds: 0 });
        if (init?.method === 'POST' && url.endsWith('widget/conversations/')) {
          if (refuse) {
            refuse = false;
            return Response.json(
              { error: 'Form check failed' },
              { status: 400 }
            );
          }
          return Response.json(
            { conversation: { id: 'c1', reference: 'DG-1000' } },
            { status: 201 }
          );
        }
        return Response.json({
          conversation: ownThread,
          messages: [],
          attachments: [],
        });
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="sales"
        locale="en"
        types={['lead']}
        errors={() => []}
      />
    );
    await writeLead();
    const trap = document.querySelector('input[name="website"]');
    expect([
      trap?.getAttribute('aria-hidden'),
      trap?.getAttribute('tabindex'),
    ]).toEqual(['true', '-1']);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(
      posts(calls).map(c => (c.body as { formToken?: string }).formToken)
    ).toEqual(['t1', 't2']);
    expect(
      screen.queryByText('Something went wrong. Please try again.')
    ).toBeNull();
  });

  it('shows the host’s captcha and sends what it hands back', async () => {
    const rendered: { el: HTMLElement; callback: (token: string) => void }[] =
      [];
    const reset = vi.fn();
    vi.stubGlobal('testCaptcha', {
      render(
        el: HTMLElement,
        options: { sitekey: string; callback: (t: string) => void }
      ) {
        expect(options.sitekey).toBe('site-key');
        rendered.push({ el, callback: options.callback });
        return 'w1';
      },
      reset,
    });
    onTestFinished(() => {
      for (const s of document.head.querySelectorAll(
        'script[src="https://captcha.test/api.js"]'
      ))
        s.remove();
    });
    let verdict = 'Captcha failed';
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method: init?.method ?? 'GET', body });
        if (url.includes('widget/session'))
          return Response.json({
            ...visitor,
            captcha: {
              script: 'https://captcha.test/api.js',
              global: 'testCaptcha',
              siteKey: 'site-key',
            },
          });
        if (url.includes('widget/form'))
          return Response.json({ token: 't1', minSeconds: 0 });
        if (init?.method === 'POST' && url.endsWith('widget/conversations/')) {
          if (verdict) {
            const error = verdict;
            verdict = '';
            return Response.json({ error }, { status: 400 });
          }
          return Response.json(
            { conversation: { id: 'c1', reference: 'DG-1000' } },
            { status: 201 }
          );
        }
        return Response.json({
          conversation: ownThread,
          messages: [],
          attachments: [],
        });
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="sales"
        locale="en"
        types={['lead']}
        errors={() => []}
      />
    );
    await writeLead();
    await waitFor(() => expect(rendered).toHaveLength(1));
    expect(
      document.head.querySelectorAll(
        'script[src="https://captcha.test/api.js"]'
      )
    ).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(
      await screen.findByText('Please confirm you are not a robot first.')
    ).toBeTruthy();
    expect(posts(calls)).toEqual([]);

    act(() => rendered[0]?.callback('stale'));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(reset).toHaveBeenCalledWith('w1'));
    expect(
      screen.getByText('Please confirm you are not a robot first.')
    ).toBeTruthy();

    act(() => rendered[0]?.callback('solved'));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(
      posts(calls).map(c => (c.body as { captchaToken?: string }).captchaToken)
    ).toEqual(['stale', 'solved']);
  });
});

describe('the notice before a message', () => {
  const notice = {
    lang: 'de',
    title: 'Wartung heute Abend',
    text: 'Siehe [Status](https://status.example.test/) oder [das](javascript:alert(1)).',
  };
  const card = () => screen.queryByRole('region', { name: 'Notice' });
  const show = (extra: Partial<Parameters<typeof Widget>[0]> = {}) =>
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
        {...extra}
      />
    );
  const press = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));

  it('shows on Home and above a new message or ticket, and not in an open conversation', async () => {
    mockApi({
      'widget/session': { ...session, notice, conversations: [ownThread] },
      'widget/conversations/c1/': {
        conversation: ownThread,
        messages: [],
        attachments: [],
      },
    });
    show();
    press('Open support');
    await waitFor(() => expect(card()?.textContent).toContain(notice.title));
    expect(card()?.querySelector('[lang="de"]')?.textContent).toContain(
      notice.title
    );

    press('Send us a message');
    expect(card()?.closest('form')).toBeTruthy();
    press('Back');
    await ticketType(/bug/);
    expect(card()?.closest('form')).toBeTruthy();
    press('Back');

    fireEvent.click(screen.getByRole('button', { name: /Export broken/ }));
    await screen.findByRole('button', { name: 'Mark as resolved' });
    expect(card()).toBeNull();
    expect(document.body.textContent).not.toContain(notice.title);
  });

  it('shows above the form of an inbox with one type, and links only to addresses that are safe', async () => {
    mockApi({ 'widget/session': { ...session, notice } });
    show({ types: ['question'] });
    press('Open support');
    await waitFor(() => expect(card()?.closest('form')).toBeTruthy());
    expect(
      [...(card()?.querySelectorAll('a') ?? [])].map(a => [
        a.textContent,
        a.href,
      ])
    ).toEqual([['Status', 'https://status.example.test/']]);
    expect(card()?.textContent).toContain('[das](javascript:alert(1))');
  });

  it.each(['the customer', 'the host'])(
    'is there as soon as %s opens the widget, in a tab that loaded before it was written',
    async who => {
      const routes: Record<string, unknown> = { 'widget/session': session };
      const calls = mockApi(routes);
      const { rerender } = show();
      await waitFor(() => expect(calls).toHaveLength(1));
      await act(async () => {});

      routes['widget/session'] = { ...session, notice };
      if (who === 'the customer') press('Open support');
      else
        rerender(
          <Widget
            api="/api/support"
            inbox="support"
            locale="en"
            errors={() => []}
            openRequest={{}}
          />
        );
      await waitFor(() => expect(card()?.textContent).toContain(notice.title));
    }
  );

  it('is read out once, and again only when its words change', async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['setInterval', 'clearInterval'],
    });
    onTestFinished(() => void vi.useRealTimers());
    const routes = { 'widget/session': { ...session, notice } };
    const calls = mockApi(routes);
    show();
    press('Open support');
    const region = document.querySelector(
      '.panel > [role="status"]'
    ) as HTMLElement;
    expect(region.textContent).toBe('');
    const said: string[] = [];
    const listen = new MutationObserver(changes => {
      if (changes.some(c => c.addedNodes.length || c.type === 'characterData'))
        said.push(region.textContent ?? '');
    });
    listen.observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    await waitFor(() => expect(said).toHaveLength(1));
    expect(said[0]).toContain('Wartung heute AbendSiehe Status oder');

    const minute = async () => {
      const before = calls.length;
      await act(async () => vi.advanceTimersByTime(60_000));
      await waitFor(() => expect(calls.length).toBeGreaterThan(before));
      await act(async () => {});
    };
    await minute();
    press('Send us a message');
    press('Back');
    press('Messages');
    press('Home');
    await minute();
    expect(card()).toBeTruthy();
    expect(said).toHaveLength(1);

    routes['widget/session'] = {
      ...session,
      notice: { ...notice, title: 'Wartung beendet' },
    };
    await minute();
    await waitFor(() => expect(said).toHaveLength(2));
    expect(said[1]).toContain('Wartung beendet');
  });
});

describe('confirming an address', () => {
  const EMAIL = 'carol@example.test';
  const visitor = { ...session, identified: false, orgs: [], uploads: false };
  const known = {
    ...visitor,
    name: null,
    email: EMAIL,
    verify: { confirmed: false, pending: true },
    conversations: [ownThread],
  };
  const confirmed = {
    ...known,
    name: 'Carol',
    verify: { confirmed: true, pending: true },
  };
  const thread = {
    'widget/conversations/c1/': {
      ...posted['widget/conversations/c1/'],
      conversation: ownThread,
    },
  };

  /** Answers by route, each with a body or a status; both may change between calls. */
  function api(routes: Record<string, unknown>) {
    const calls: Call[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const path = Object.keys(routes)
          .filter(k => url.includes(k))
          .sort((a, b) => b.length - a.length)[0];
        const answer = path ? routes[path] : {};
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return typeof answer === 'number'
          ? new Response(JSON.stringify({ error: 'Refused' }), {
              status: answer,
            })
          : new Response(JSON.stringify(answer), { status: 200 });
      })
    );
    return calls;
  }
  const show = (types?: string[]) =>
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={types}
        errors={() => []}
      />
    );
  const sentTo = (calls: Call[], path: string) =>
    calls.filter(c => c.method !== 'GET' && c.url.endsWith(path));
  const click = (name: string) =>
    fireEvent.click(screen.getByRole('button', { name }));
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  async function openThread(routes: Record<string, unknown>) {
    const calls = api(Object.assign(routes, thread));
    show();
    click('Open support');
    fireEvent.click(
      await screen.findByRole('button', { name: /Export broken/ })
    );
    await screen.findByText('Broken');
    return calls;
  }

  it.each([
    ['a message', undefined, /Send us a message/, 'Message'],
    ['the only form', ['lead'], null, 'What can we help you with?'],
  ])(
    'asks where to reach the visitor only once %s is written, and keeps it when they cancel',
    async (_, types, open, label) => {
      const calls = api({
        'widget/session': { ...visitor, verify: { confirmed: false } },
        'widget/form': { token: 'form', minSeconds: 0 },
        ...posted,
      });
      show(types);
      click('Open support');
      if (open)
        fireEvent.click(await screen.findByRole('button', { name: open }));
      const message = await screen.findByRole('textbox', { name: label });
      expect(screen.queryByLabelText('Work email')).toBeNull();

      message.innerHTML = 'How much is it?';
      fireEvent.input(message);
      click('Send message');
      const email = screen.getByLabelText('Work email');
      expect(document.activeElement).toBe(email);
      expect(sentTo(calls, 'widget/conversations/')).toEqual([]);

      fireEvent.keyDown(email, { key: 'Escape' });
      expect(screen.queryByLabelText('Work email')).toBeNull();
      expect(message.textContent).toBe('How much is it?');

      click('Send message');
      fill('Work email', EMAIL);
      fill('Name (optional)', 'Carol');
      click('Send message');
      await screen.findByText('Broken');
      expect(sentTo(calls, 'widget/conversations/')[0]?.body).toMatchObject({
        body: 'How much is it?',
        email: EMAIL,
        name: 'Carol',
      });
    }
  );

  it('asks a visitor whose address is confirmed for nothing', async () => {
    const calls = api({
      'widget/session': confirmed,
      'widget/form': { token: 'form', minSeconds: 0 },
      ...posted,
    });
    show();
    click('Open support');
    fireEvent.click(
      await screen.findByRole('button', { name: /Send us a message/ })
    );
    expect(screen.getByText(`Verified: ${EMAIL}`)).toBeTruthy();
    const message = screen.getByRole('textbox', { name: 'Message' });
    message.innerHTML = 'Again';
    fireEvent.input(message);
    click('Send message');
    await screen.findByText('Broken');
    expect(sentTo(calls, 'widget/conversations/')[0]?.body).toMatchObject({
      body: 'Again',
      email: EMAIL,
    });
  });

  it('takes the code in the conversation, also pasted with a space, and then shows the address as verified', async () => {
    const routes: Record<string, unknown> = { 'widget/session': known };
    const calls = await openThread(routes);
    expect(
      screen.getByText(
        `We sent a code to ${EMAIL}. Enter it to confirm your address.`
      )
    ).toBeTruthy();
    const field = screen.getByRole('textbox', { name: 'Six-digit code' });
    expect(field.getAttribute('autocomplete')).toBe('one-time-code');
    expect(field.getAttribute('inputmode')).toBe('numeric');
    fill('Six-digit code', '123 456');
    routes['widget/session'] = confirmed;
    click('Confirm');
    expect(await screen.findByText(`Verified: ${EMAIL}`)).toBeTruthy();
    expect(screen.queryByLabelText('Six-digit code')).toBeNull();
    expect(sentTo(calls, 'widget/code/confirm/')[0]?.body).toEqual({
      inbox: 'support',
      code: '123456',
      email: EMAIL,
    });
  });

  it.each([
    [400, 'That code is not right. Check it and try again.'],
    [410, 'That code has expired. Send a new one.'],
    [429, 'Too many attempts. Try again in an hour.'],
    [500, 'Something went wrong. Please try again.'],
  ])('says why a code was refused with %i', async (status, text) => {
    await openThread({
      'widget/session': known,
      'widget/code/confirm': status,
    });
    fill('Six-digit code', '123456');
    click('Confirm');
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });

  it('offers a code when none is out, and says when no more can be sent', async () => {
    const calls = await openThread({
      'widget/session': {
        ...known,
        verify: { confirmed: false, pending: false },
      },
      'widget/code/': {},
    });
    expect(screen.queryByLabelText('Six-digit code')).toBeNull();
    click('Send a code');
    await screen.findByText('A new code is on its way.');
    expect(sentTo(calls, 'widget/code/')[0]?.body).toEqual({
      inbox: 'support',
      email: EMAIL,
    });
    expect(screen.getByLabelText('Six-digit code')).toBeTruthy();
    cleanup();

    await openThread({ 'widget/session': known, 'widget/code/': 429 });
    click('Send again');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No more codes can be sent right now. Try again in an hour.'
    );
  });

  it('keeps the code field and what is in it after a wrong code, also for a code sent from the card', async () => {
    await openThread({
      'widget/session': {
        ...known,
        verify: { confirmed: false, pending: false },
      },
      'widget/code/': {},
      'widget/code/confirm': 400,
    });
    click('Send a code');
    await screen.findByLabelText('Six-digit code');
    fill('Six-digit code', '123456');
    click('Confirm');
    await screen.findByText('That code is not right. Check it and try again.');
    expect(
      (screen.getByLabelText('Six-digit code') as HTMLInputElement).value
    ).toBe('123456');
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
    expect(
      screen.getByText(
        `We sent a code to ${EMAIL}. Enter it to confirm your address.`
      )
    ).toBeTruthy();
  });

  it('takes one answer at a time: nothing can be pressed again while a code is checked', async () => {
    const calls = await openThread({ 'widget/session': known });
    const answer = vi.mocked(fetch).getMockImplementation();
    let finish = () => {};
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes('widget/code'))
        await new Promise<void>(done => {
          finish = done;
        });
      return answer?.(input, init) as Promise<Response>;
    });
    const disabled = (name: string) =>
      (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
    fill('Six-digit code', '123456');
    click('Confirm');
    expect(disabled('Confirm')).toBe(true);
    expect(disabled('Send again')).toBe(true);
    await act(async () => finish());
    await waitFor(() => expect(disabled('Confirm')).toBe(false));
    expect(sentTo(calls, 'widget/code/confirm/')).toHaveLength(1);
  });

  it('follows the changes of whoever it has become once the address is confirmed', async () => {
    const live = { ...known, realtime: true };
    const routes: Record<string, unknown> = { 'widget/session': live };
    const calls = await openThread(routes);
    const streams = () =>
      calls.filter(c => c.url.includes('widget/events')).length;
    await waitFor(() => expect(streams()).toBe(1));
    fill('Six-digit code', '123456');
    routes['widget/session'] = { ...confirmed, realtime: true };
    click('Confirm');
    await screen.findByText(`Verified: ${EMAIL}`);
    await waitFor(() => expect(streams()).toBe(2));
  });

  it('changes the address from the card', async () => {
    const routes: Record<string, unknown> = { 'widget/session': known };
    const calls = await openThread(routes);
    expect(document.activeElement).not.toBe(
      screen.getByLabelText('Six-digit code')
    );
    click('Change address');
    expect(screen.queryByLabelText('Name (optional)')).toBeNull();
    fill('Work email', 'Carol@New.test');
    routes['widget/session'] = { ...known, email: 'carol@new.test' };
    click('Send a code');
    await screen.findByText(
      'We sent a code to carol@new.test. Enter it to confirm your address.'
    );
    expect(document.activeElement).toBe(
      screen.getByLabelText('Six-digit code')
    );
    expect(sentTo(calls, 'widget/code/')[0]?.body).toEqual({
      inbox: 'support',
      email: 'carol@new.test',
    });
    expect(sentTo(calls, 'widget/contact/')).toEqual([]);
  });

  it('shows a new name as soon as it is saved', async () => {
    const routes: Record<string, unknown> = { 'widget/session': confirmed };
    const calls = await openThread(routes);
    const loads = () =>
      calls.filter(c => c.url.includes('widget/session')).length;
    click('Your details');
    fill('Name (optional)', 'Carol Ng');
    routes['widget/session'] = { ...confirmed, name: 'Carol Ng' };
    await act(async () => {});
    const before = loads();
    click('Save');
    await waitFor(() => expect(loads()).toBe(before + 1));
    await act(async () => {});
    click('Your details');
    expect(
      (screen.getByLabelText('Name (optional)') as HTMLInputElement).value
    ).toBe('Carol Ng');
  });

  it('edits the name at once and asks for a code before a new address counts', async () => {
    const routes: Record<string, unknown> = { 'widget/session': confirmed };
    const calls = await openThread(routes);
    expect(screen.queryByLabelText('Six-digit code')).toBeNull();
    click('Your details');
    fill('Name (optional)', 'Carol Ng');
    fill('Work email', 'carol@new.test');
    click('Save');
    expect(
      await screen.findByText(/We sent a code to carol@new\.test/)
    ).toBeTruthy();
    expect(screen.getByText(`Verified: ${EMAIL}`)).toBeTruthy();
    expect(sentTo(calls, 'widget/contact/')).toMatchObject([
      { method: 'PATCH', body: { inbox: 'support', name: 'Carol Ng' } },
    ]);
    expect(document.activeElement).toBe(
      screen.getByLabelText('Six-digit code')
    );
    fill('Six-digit code', '654321');
    routes['widget/session'] = { ...confirmed, email: 'carol@new.test' };
    click('Confirm');
    await screen.findByText('Verified: carol@new.test');
    expect(screen.queryByLabelText('Six-digit code')).toBeNull();
    expect(sentTo(calls, 'widget/code/confirm/')[0]?.body).toEqual({
      inbox: 'support',
      code: '654321',
      email: 'carol@new.test',
    });
  });

  it('shows none of it where addresses are not confirmed', async () => {
    await openThread({ 'widget/session': { ...known, verify: null } });
    expect(screen.queryByLabelText('Six-digit code')).toBeNull();
    expect(screen.queryByText(/^Verified/)).toBeNull();
  });
});

describe('a reply in progress', () => {
  /** Opens the conversation; POSTs of a message wait for `release`. */
  async function open(person = { email: 'ada@example.test' }) {
    const calls: Call[] = [];
    let release = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        if (url.endsWith('/messages/'))
          await new Promise<void>(done => {
            release = done;
          });
        return new Response(
          JSON.stringify(
            url.includes('widget/session')
              ? { ...session, ...person, conversations: [ownThread] }
              : url.includes('widget/conversations/c1/')
                ? posted['widget/conversations/c1/']
                : {}
          )
        );
      })
    );
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        errors={() => []}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    await toThread();
    return { calls, release: () => act(async () => release()) };
  }
  const toThread = async () => {
    fireEvent.click(
      await screen.findByRole('button', { name: /Export broken/ })
    );
    await screen.findByText('Broken');
  };
  const box = () => screen.getByRole('textbox', { name: 'Write a reply…' });
  const write = (text: string) => {
    box().innerHTML = text;
    fireEvent.input(box());
  };
  const send = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

  it('keeps what was typed while the message before it was sending', async () => {
    const { release } = await open();
    write('First');
    send();
    write('First, and a second thought');
    await release();
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement)
          .disabled
      ).toBe(false)
    );
    expect(box().textContent).toBe('First, and a second thought');
  });

  it('is still there after Escape closed the panel', async () => {
    await open();
    write('Half a sentence');
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    await toThread();
    expect(box().textContent).toBe('Half a sentence');
  });

  it('is gone once sent, also when the panel closed before the answer came', async () => {
    const { release } = await open();
    write('All of it');
    send();
    fireEvent.keyDown(box(), { key: 'Escape' });
    await release();
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    await toThread();
    expect(box().textContent).toBe('');
  });

  it('is not offered again when the conversation is opened before the answer came', async () => {
    const { release } = await open();
    write('All of it');
    send();
    fireEvent.keyDown(box(), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    await toThread();
    expect(box().textContent).toBe('');
    await release();
    expect(box().textContent).toBe('');
  });

  it('is not shown to the next person who signs in on the same page', async () => {
    const person = { email: 'ada@example.test' };
    await open(person);
    write('Between us');
    fireEvent.keyDown(box(), { key: 'Escape' });
    person.email = 'ben@example.test';
    fireEvent.click(screen.getByRole('button', { name: 'Open support' }));
    await toThread();
    await waitFor(() => expect(box().textContent).toBe(''));
  });

  it('counts an answer as seen only once the tab is looked at', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    onTestFinished(() => hidden.mockRestore());
    const { calls } = await open();
    const seen = () => calls.filter(c => c.url.endsWith('/seen/')).length;
    expect(seen()).toBe(0);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(seen()).toBe(1));
    fireEvent(document, new Event('visibilitychange'));
    expect(seen()).toBe(1);
    // Up to what they were shown, not to what arrived since.
    expect(calls.find(c => c.url.endsWith('/seen/'))?.body).toEqual({
      until: '2026-01-01T00:00:00.000Z',
    });
  });
});

it('writes in as the visitor another tab has become since this one opened', async () => {
  const token = 'v'.repeat(43);
  onTestFinished(() => localStorage.clear());
  const visitors: (string | undefined)[] = [];
  const visitor = { ...session, identified: false, orgs: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('widget/conversations/'))
        visitors.push(
          (init.headers as Record<string, string>)['x-helpdesk-visitor']
        );
      return new Response(
        JSON.stringify(
          url.includes('widget/session')
            ? visitor
            : url.includes('widget/form')
              ? { token: 'form', minSeconds: 0 }
              : url.endsWith('widget/conversations/')
                ? {
                    ...posted['widget/conversations/'],
                    ...(visitors.at(-1) ? {} : { visitorToken: token }),
                  }
                : posted['widget/conversations/c1/']
        )
      );
    })
  );
  const tabs = [0, 1].map(() =>
    render(
      <Widget
        api="/api/support"
        inbox="support"
        locale="en"
        types={['lead']}
        errors={() => []}
      />
    )
  );
  for (const { container } of tabs) {
    const tab = within(container);
    fireEvent.click(tab.getByRole('button', { name: 'Open support' }));
    fireEvent.change(await tab.findByLabelText('Work email'), {
      target: { value: 'ada@example.test' },
    });
    const message = tab.getByRole('textbox', {
      name: 'What can we help you with?',
    });
    message.innerHTML = 'Pricing?';
    fireEvent.input(message);
    fireEvent.click(tab.getByRole('button', { name: 'Send message' }));
    await tab.findByText('Broken');
  }
  expect(visitors).toEqual([undefined, token]);
});
