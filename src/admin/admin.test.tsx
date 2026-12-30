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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { ApiError } from '../ui/api';
import { HELPDESK_REMOTE } from './context';
import { HelpdeskAdmin } from './index';
import { formatSnooze } from './snooze';
import { setAsideOn, setQueueOn, setSidebarOn } from './ui';

const me = {
  agent: { id: 'a1', name: 'Agent', role: 'agent' },
  referencePrefix: 'DG',
  types: ['question', 'bug'],
  statuses: ['open', 'pending', 'resolved'],
  priorities: ['low', 'normal', 'high', 'urgent'],
  defaultPriority: 'normal',
  priorityLabels: {},
  tiers: [],
  channels: ['widget', 'email', 'agent', 'api'],
  sla: false,
  ratingScale: 2,
  inboxes: ['support', 'sales'],
  inboxNames: { sales: { en: 'Sales' } },
  inboxHours: {},
  segments: {},
  leadStages: ['lead', 'customer'],
  dealStages: ['new', 'won'],
  customFields: {},
  ai: false,
  auditLog: true,
  aiFeatures: {
    classify: false,
    title: false,
    summary: false,
    duplicates: false,
    draft: false,
    rewrite: false,
  },
  features: { deals: true, canned: true, overview: true },
};

const allAi = {
  classify: true,
  title: true,
  summary: true,
  duplicates: true,
  draft: true,
  rewrite: true,
};

const conversation = {
  id: 'c1',
  reference: 'DG-1000',
  subject: 'Export broken',
  type: 'bug',
  status: 'open',
  priority: 'high',
  inbox: 'support',
  waitingSince: new Date(Date.now() - 3 * 3600_000).toISOString(),
  lastMessageAt: new Date().toISOString(),
  assigneeId: null,
  companyId: null,
  tags: ['billing'],
  contact: { id: 'p1', name: 'Ada', email: 'ada@example.test' },
  context: { url: 'javascript:alert(1)', title: 'Controls' },
  aiSuggestion: null,
};

const routes: Record<string, unknown> = {
  'agent/me/': me,
  'agent/conversations/?': { conversations: [conversation] },
  'agent/conversations/c1/': {
    conversation,
    contact: {
      id: 'p1',
      name: 'Ada',
      email: 'ada@example.test',
      verified: true,
    },
    company: null,
    suggestedCompany: null,
    customerContext: {},
    participants: [],
    viewers: [],
    messages: [
      {
        id: 'm1',
        authorType: 'contact',
        body: 'The CSV export fails',
        internal: false,
        createdAt: new Date().toISOString(),
        agentName: null,
        contactName: 'Ada',
      },
    ],
    attachments: [],
    events: [],
  },
  'agent/agents/': { agents: [] },
  'agent/canned/': { replies: [] },
  'agent/tags/': { tags: ['billing', 'vip'] },
  'agent/views/': { views: [] },
  'agent/notifications/': { unread: 0, notifications: [] },
  'agent/settings/': { confirmation: {} },
  'agent/audit/': { entries: [] },
  'agent/deals/': { deals: [] },
  'agent/overview/?days=30': {
    openHours: false,
    sla: false,
    ratingScale: 2,
    ratings: { good: 3, bad: 1, average: null },
    total: numbers({ new: 4, resolved: 2, firstResponse: 2, resolution: 50 }),
    inboxes: [
      numbers({
        inbox: 'sales',
        new: 4,
        resolved: 2,
        firstResponse: 2,
        resolution: 50,
      }),
    ],
    agents: [
      numbers({
        agentId: null,
        name: null,
        new: 4,
        resolved: 2,
        firstResponse: 0.5,
        resolution: null,
      }),
    ],
    tiers: [],
    priorities: [
      numbers({
        priority: 'normal',
        new: 4,
        resolved: 2,
        firstResponse: 2,
        resolution: 50,
      }),
    ],
    channels: [
      numbers({
        channel: 'widget',
        new: 4,
        resolved: 2,
        firstResponse: 2,
        resolution: 50,
      }),
    ],
    breaches: [],
    tags: [{ tag: 'billing', count: 3 }],
  },
  'agent/overview/?days=7': {
    openHours: false,
    sla: false,
    ratingScale: 2,
    total: numbers({
      new: 0,
      resolved: 0,
      firstResponse: null,
      resolution: null,
    }),
    inboxes: [],
    agents: [],
    tiers: [],
    priorities: [],
    channels: [],
    breaches: [],
    tags: [],
  },
};

/** A Statistics row with the figures the fixture leaves out at their empty values. */
function numbers<T extends object>(row: T) {
  return {
    reopened: 0,
    firstResponseP90: null,
    resolutionP90: null,
    response: { met: 0, breached: 0 },
    resolutionTarget: { met: 0, breached: 0 },
    ...row,
  };
}

const original = routes['agent/conversations/c1/'];

// jsdom has no popover: a Menu is opened the way a browser does on its button, by hand.
const openMenu = (button: HTMLElement) => {
  const pop = document.getElementById(
    button.getAttribute('popovertarget') as string
  ) as HTMLElement;
  pop.style.display = 'block';
  fireEvent(pop, Object.assign(new Event('toggle'), { newState: 'open' }));
  return pop;
};
const sidebar = () =>
  screen.findByRole('navigation', { name: 'Views and inboxes' });
const openTray = async () =>
  fireEvent.click(await screen.findByRole('button', { name: 'Filters' }));

// A URL with no entry in `routes` fails the test instead of getting an empty body.
const unrouted: string[] = [];
const respond = (url: string) => {
  const key = Object.keys(routes)
    .sort((a, b) => b.length - a.length)
    .find(k => url.includes(k));
  if (key) return new Response(JSON.stringify(routes[key]));
  unrouted.push(url);
  return new Response('{}', { status: 404 });
};

// jsdom has no modal dialogs.
const stubDialogs = () => {
  const { showModal, close } = HTMLDialogElement.prototype;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
  onTestFinished(() => {
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
  });
};

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, '', '/support/conversations/');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => respond(String(input)))
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  expect(unrouted.splice(0)).toEqual([]);
});

describe('HelpdeskAdmin', () => {
  it('links a conversation reference in a message to the inbox search for it', async () => {
    const base = original as { messages: { body: string }[] };
    routes['agent/conversations/c1/'] = {
      ...base,
      messages: [
        { ...base.messages[0], body: 'Same as DG-1001, please check' },
      ],
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const link = await screen.findByRole('link', { name: 'DG-1001' });
    expect(link.getAttribute('href')).toBe(
      '/support/conversations/?q=DG-1001&status=any'
    );

    fireEvent.click(link);
    expect(window.location.search).toBe('?q=DG-1001&status=any');
  });

  it('links a reference in the format the host set, and the numbered ones from before', async () => {
    const base = original as { messages: { body: string }[] };
    routes['agent/me/'] = { ...me, referenceFormat: '###X-###X' };
    routes['agent/conversations/c1/'] = {
      ...base,
      messages: [
        { ...base.messages[0], body: 'Same as DG-321T-345S and DG-1001' },
      ],
    };
    onTestFinished(() => {
      routes['agent/me/'] = me;
      routes['agent/conversations/c1/'] = original;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const link = await screen.findByRole('link', { name: 'DG-321T-345S' });
    expect(link.getAttribute('href')).toBe(
      '/support/conversations/?q=DG-321T-345S&status=any'
    );
    expect(screen.getByRole('link', { name: 'DG-1001' })).toBeTruthy();
  });

  it('lists a message’s files under it, and the widget’s uploads under the opening message', async () => {
    const base = original as {
      messages: { id: string; body: string; createdAt: string }[];
    };
    routes['agent/conversations/c1/'] = {
      ...base,
      messages: [
        base.messages[0],
        {
          ...base.messages[0],
          id: 'm2',
          body: 'Here is the log',
          createdAt: new Date(Date.now() + 1000).toISOString(),
        },
      ],
      attachments: [
        {
          id: 'a1',
          messageId: null,
          filename: 'export.csv',
          contentType: 'text/plain',
          size: 10,
        },
        {
          id: 'a2',
          messageId: 'm2',
          filename: 'app.log',
          contentType: 'text/plain',
          size: 20,
        },
        {
          id: 'a3',
          messageId: 'm2',
          filename: 'spinner.gif',
          contentType: 'image/gif',
          size: 30,
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('Here is the log');
    const files = (text: string) =>
      Array.from(
        (
          screen.getByText(text).closest('article') as HTMLElement
        ).querySelectorAll('.sa-msg-files a')
      ).map(a => {
        const image = a.querySelector('img');
        return image
          ? `<img ${image.alt}> ${image.getAttribute('src')}: ${a.getAttribute('href')}`
          : `${a.textContent}: ${a.getAttribute('href')}`;
      });
    expect(files('The CSV export fails')).toEqual([
      expect.stringMatching(
        /^export\.csv: .*\/agent\/conversations\/c1\/attachments\/a1\/$/
      ),
    ]);
    expect(files('Here is the log')).toEqual([
      expect.stringMatching(
        /^app\.log: .*\/agent\/conversations\/c1\/attachments\/a2\/$/
      ),
      expect.stringMatching(/^<img spinner\.gif> (.*\/attachments\/a3\/): \1$/),
    ]);
  });

  it('offers the host’s links for the customer beside the conversation', async () => {
    routes['agent/conversations/c1/'] = {
      ...(original as object),
      links: [
        {
          label: { en: 'Open in Acme admin', de: 'In Acme öffnen' },
          url: 'https://app.test/users/7',
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
    });
    // sessionStorage is cleared before each test, so the open panel stays in this one.
    vi.stubGlobal('localStorage', sessionStorage);
    localStorage.setItem('helpdesk.aside', 'open');
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const link = await screen.findByRole('link', {
      name: /Open in Acme admin/,
    });
    expect(link.getAttribute('href')).toBe('https://app.test/users/7');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('blocks a sender from their contact page and marks them blocked', async () => {
    let blocked = false;
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('agent/contacts/p1/')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            blocked = true;
            return new Response(JSON.stringify({ contact: {} }));
          }
          return new Response(
            JSON.stringify({
              contact: {
                id: 'p1',
                name: 'Spam Bot',
                email: 'spam@bot.test',
                companyId: null,
                leadStage: null,
                tags: [],
                custom: {},
                blocked,
                createdAt: new Date().toISOString(),
              },
              identities: [],
              company: null,
              conversations: [],
              timeline: [],
              deals: [],
            })
          );
        }
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/contacts/p1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    openMenu(await screen.findByRole('button', { name: 'More options' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Block sender' })
    );

    await waitFor(() => expect(patches).toEqual([{ blocked: true }]));
    expect(await screen.findByText('Blocked')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unblock sender' })).toBeTruthy();
  });

  it('shows when the contact was last seen through the widget', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.endsWith('agent/contacts/p1/')) {
          return new Response(
            JSON.stringify({
              contact: {
                id: 'p1',
                name: 'Mia Keller',
                email: 'mia@harbor.test',
                companyId: null,
                leadStage: null,
                tags: [],
                custom: {},
                createdAt: new Date(Date.now() - 864e5 * 9).toISOString(),
                lastSeenAt: new Date(Date.now() - 3 * 36e5).toISOString(),
              },
              identities: [],
              company: null,
              conversations: [],
              timeline: [],
              deals: [],
            })
          );
        }
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/contacts/p1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    expect(await screen.findByText('Last seen 3 hours ago')).toBeTruthy();
  });

  it('keeps a lead stage the host removed when saving other changes to a contact', async () => {
    stubDialogs();
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('agent/contacts/p1/')) {
          if (init?.method === 'PATCH') {
            patches.push(JSON.parse(String(init.body)));
            return new Response(JSON.stringify({ contact: {} }));
          }
          return new Response(
            JSON.stringify({
              contact: {
                id: 'p1',
                name: 'Ada',
                email: 'ada@example.test',
                companyId: null,
                leadStage: 'trial',
                tags: [],
                custom: { gone: 'kept' },
                createdAt: new Date().toISOString(),
              },
              identities: [],
              company: null,
              conversations: [],
              timeline: [],
              deals: [],
            })
          );
        }
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/contacts/p1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    const stage = within(dialog).getByRole('combobox', {
      name: 'Lead stage',
    }) as HTMLSelectElement;
    expect(stage.selectedOptions[0]?.textContent).toBe('trial');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Ada Lovelace' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(patches).toEqual([
        {
          name: 'Ada Lovelace',
          leadStage: 'trial',
          tags: [],
          custom: { gone: 'kept' },
        },
      ])
    );
  });

  it('shows a deal whose stage the host removed in a column of its own, and moves it to a configured stage', async () => {
    const deal = {
      id: 'd1',
      title: 'Pilot',
      stage: 'trial',
      value: '1200',
      currency: 'CHF',
      companyId: null,
      companyName: null,
      contactName: null,
      expectedCloseAt: null,
      createdAt: new Date().toISOString(),
      stageChangedAt: new Date().toISOString(),
    };
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('agent/deals/d1/') && init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body));
          patches.push(body);
          Object.assign(deal, body);
          return new Response(JSON.stringify({ deal }));
        }
        if (url.endsWith('agent/deals/'))
          return new Response(JSON.stringify({ deals: [deal] }));
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/deals/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const removed = await screen.findByRole('region', { name: 'trial' });
    expect(
      screen.getAllByRole('region').map(r => r.getAttribute('aria-label'))
    ).toEqual(['New', 'Won', 'trial']);
    const card = within(removed).getByRole('button', { name: /Pilot/ });

    const dataTransfer = { setData: vi.fn(), getData: () => 'd1' };
    fireEvent.dragStart(card, { dataTransfer });
    const won = screen.getByRole('region', { name: 'Won' });
    fireEvent.dragOver(won, { dataTransfer });
    fireEvent.drop(won, { dataTransfer });

    await waitFor(() => expect(patches).toEqual([{ stage: 'won' }]));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'trial' })).toBeNull()
    );
    expect(
      within(screen.getByRole('region', { name: 'Won' })).getByRole('button', {
        name: /Pilot/,
      })
    ).toBeTruthy();
  });

  it('keeps the removed stage of a deal saved from its dialog', async () => {
    stubDialogs();
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('agent/deals/d1/') && init?.method === 'PATCH') {
          patches.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ deal: {} }));
        }
        if (url.endsWith('agent/deals/'))
          return new Response(
            JSON.stringify({
              deals: [
                {
                  id: 'd1',
                  title: 'Pilot',
                  stage: 'trial',
                  value: null,
                  currency: 'CHF',
                  companyId: null,
                  companyName: null,
                  contactName: null,
                  expectedCloseAt: null,
                  createdAt: new Date().toISOString(),
                  stageChangedAt: new Date().toISOString(),
                },
              ],
            })
          );
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/deals/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(await screen.findByRole('button', { name: /Pilot/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(patches).toEqual([
        {
          title: 'Pilot',
          stage: 'trial',
          value: null,
          expectedCloseAt: null,
          custom: {},
        },
      ])
    );
  });

  it('shows and saves a deal\u2019s custom fields, keeping values of fields the host removed', async () => {
    stubDialogs();
    routes['agent/me/'] = {
      ...me,
      customFields: {
        deal: [
          {
            key: 'region',
            label: { en: 'Region', de: 'Region' },
            type: 'select',
            options: ['emea', 'apac'],
          },
          {
            key: 'seats',
            label: { en: 'Seats', de: 'Plätze' },
            type: 'number',
          },
        ],
      },
    };
    onTestFinished(() => {
      routes['agent/me/'] = me;
    });
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('agent/deals/d1/') && init?.method === 'PATCH') {
          patches.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ deal: {} }));
        }
        if (url.endsWith('agent/deals/'))
          return new Response(
            JSON.stringify({
              deals: [
                {
                  id: 'd1',
                  title: 'Pilot',
                  stage: 'new',
                  value: null,
                  currency: 'CHF',
                  companyId: null,
                  companyName: null,
                  contactName: null,
                  expectedCloseAt: null,
                  createdAt: new Date().toISOString(),
                  stageChangedAt: new Date().toISOString(),
                  custom: { region: 'emea', seats: 5, legacy: 'kept' },
                },
              ],
            })
          );
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/deals/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(await screen.findByRole('button', { name: /Pilot/ }));
    const dialog = screen.getByRole('dialog');
    expect(
      (
        within(dialog).getByRole('combobox', {
          name: 'Region',
        }) as HTMLSelectElement
      ).value
    ).toBe('emea');
    fireEvent.change(
      within(dialog).getByRole('spinbutton', { name: 'Seats' }),
      {
        target: { value: '12' },
      }
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(patches).toEqual([
        expect.objectContaining({
          custom: { region: 'emea', seats: 12, legacy: 'kept' },
        }),
      ])
    );
  });

  it('lists waiting conversations and opens one as a deep link', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const row = await screen.findByRole('link', { name: /DG-1000/ });
    expect(screen.getByText('3 hr')).toBeTruthy();

    fireEvent.click(row);
    expect(window.location.pathname).toBe('/support/conversations/c1/');
    expect(await screen.findByText('The CSV export fails')).toBeTruthy();
  });

  it('opens a saved view with its count, and saves the current filters as a new one', async () => {
    routes['agent/views/'] = {
      views: [
        {
          id: 'v1',
          name: 'Urgent anywhere',
          query: 'status=any&priority=high',
          shared: true,
          count: 3,
        },
      ],
    };
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    onTestFinished(() => {
      routes['agent/views/'] = { views: [] };
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    });
    const posts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ view: {} }), { status: 201 });
        }
        return respond(String(input));
      })
    );
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await openTray();
    const views = await sidebar();
    const view = await within(views).findByRole('button', {
      name: /Urgent anywhere/,
    });
    expect(view.textContent).toBe('Urgent anywhere 3');

    fireEvent.click(view);
    expect(window.location.search).toBe('?status=any&priority=high');
    await waitFor(() => expect(view.getAttribute('aria-current')).toBe('true'));
    expect(
      screen.getByRole('heading', { name: 'Urgent anywhere' })
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delete view' })).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Assignee' }), {
      target: { value: 'none' },
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save as view' })
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Up for grabs' },
    });
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Share with the team' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(posts).toEqual([
        {
          name: 'Up for grabs',
          query: 'status=any&assignee=none&priority=high',
          shared: true,
        },
      ])
    );
  });

  it('opens a saved view in the order it was saved with, and keeps the current order for the other entries', async () => {
    routes['agent/views/'] = {
      views: [
        {
          id: 'v1',
          name: 'Billing',
          query: 'status=open&tag=billing',
          shared: false,
          count: 1,
        },
        {
          id: 'v2',
          name: 'Billing by priority',
          query: 'status=open&tag=billing&sort=priority',
          shared: true,
          count: 1,
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/views/'] = { views: [] };
    });
    window.history.replaceState(null, '', '/support/?sort=priority');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const views = await sidebar();
    fireEvent.click(within(views).getByRole('button', { name: /Unassigned/ }));
    expect(new URLSearchParams(window.location.search).get('sort')).toBe(
      'priority'
    );

    const billing = await within(views).findByRole('button', {
      name: 'Billing 1',
    });
    fireEvent.click(billing);
    expect(new URLSearchParams(window.location.search).has('sort')).toBe(false);
    await waitFor(() =>
      expect(billing.getAttribute('aria-current')).toBe('true')
    );
  });

  it('opens the list of shortcuts from the tray where the sidebar does not fit', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    onTestFinished(() => {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await openTray();
    fireEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    expect(
      await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    ).toBeTruthy();
  });

  it('lists saved views in the sidebar, and keeps the save link in the tray', async () => {
    routes['agent/views/'] = {
      views: [
        {
          id: 'v1',
          name: 'Urgent anywhere',
          query: 'status=any&priority=high',
          shared: false,
          count: 1,
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/views/'] = { views: [] };
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const view = await within(await sidebar()).findByRole('button', {
      name: /Urgent anywhere/,
    });
    expect(view.textContent).toBe('Urgent anywhere 1');

    fireEvent.click(screen.getByRole('button', { name: 'Unassigned' }));
    expect(screen.queryByRole('button', { name: 'Save as view' })).toBeNull();
    await openTray();
    const save = await screen.findByRole('button', { name: 'Save as view' });
    expect(save.closest('.sa-filters-foot')).not.toBeNull();
  });

  it('saves the default Open list as a view, and resets the filters from the tray', async () => {
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    onTestFinished(() => {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    });
    const posts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ view: {} }), { status: 201 });
        }
        return respond(String(input));
      })
    );
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await openTray();
    expect(screen.queryByRole('button', { name: 'Reset view' })).toBeNull();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save as view' })
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Open' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(posts).toEqual([
        { name: 'Open', query: 'status=open', shared: false },
      ])
    );

    fireEvent.click(screen.getByRole('button', { name: 'Unassigned' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset view' }));
    expect(window.location.pathname + window.location.search).toBe(
      '/support/conversations/'
    );
    expect(screen.queryByRole('button', { name: 'Reset view' })).toBeNull();
  });

  it('filters the inbox by any agent from the tray', async () => {
    routes['agent/agents/'] = {
      agents: [
        { id: 'a1', name: 'Agent', email: 'agent@devguard.test' },
        { id: 'a2', name: 'Bea', email: 'bea@devguard.test' },
      ],
    };
    onTestFinished(() => {
      routes['agent/agents/'] = { agents: [] };
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await openTray();
    const select = await screen.findByRole('combobox', { name: 'Assignee' });
    await within(select).findByRole('option', { name: 'Bea' });
    fireEvent.change(select, { target: { value: 'a2' } });
    expect(window.location.search).toBe('?status=open&assignee=a2');
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe('a2'));
  });

  it('shows a service-level warning and breach on the bell by their target', async () => {
    routes['agent/notifications/'] = {
      unread: 2,
      notifications: [
        {
          kind: 'sla-breach',
          conversationId: 'c1',
          reference: 'DG-1000',
          subject: 'Export broken',
          who: 'reply',
          at: new Date().toISOString(),
        },
        {
          kind: 'sla-warning',
          conversationId: 'c1',
          reference: 'DG-1000',
          subject: 'Export broken',
          who: 'response',
          at: new Date().toISOString(),
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/notifications/'] = { unread: 0, notifications: [] };
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    openMenu(await screen.findByLabelText('Notifications, 2 new'));
    expect(
      await screen.findByText('The next reply target for DG-1000 was missed')
    ).toBeTruthy();
    expect(
      screen.getByText('The response target for DG-1000 is close')
    ).toBeTruthy();
  });

  it('shows a chat nobody has taken on the bell, from a visitor without a name too', async () => {
    routes['agent/notifications/'] = {
      unread: 2,
      notifications: [
        {
          kind: 'chat',
          conversationId: 'c1',
          reference: 'DG-1000',
          subject: null,
          who: 'Ada',
          at: new Date().toISOString(),
        },
        {
          kind: 'chat',
          conversationId: 'c2',
          reference: 'DG-1001',
          subject: null,
          who: null,
          at: new Date().toISOString(),
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/notifications/'] = { unread: 0, notifications: [] };
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    openMenu(await screen.findByLabelText('Notifications, 2 new'));
    expect(await screen.findByText('Ada started chat DG-1000')).toBeTruthy();
    expect(screen.getByText('Someone started chat DG-1001')).toBeTruthy();
  });

  it('counts new notifications on the bell and in the tab title, marks them seen when opened, and opens their conversation', async () => {
    routes['agent/notifications/'] = {
      unread: 2,
      notifications: [
        {
          kind: 'reply',
          conversationId: 'c1',
          reference: 'DG-1000',
          subject: 'Export broken',
          who: 'Ada',
          at: new Date().toISOString(),
        },
        {
          kind: 'assigned',
          conversationId: 'c1',
          reference: 'DG-1000',
          subject: 'Export broken',
          who: null,
          at: new Date().toISOString(),
        },
      ],
    };
    document.title = 'Support';
    onTestFinished(() => {
      routes['agent/notifications/'] = { unread: 0, notifications: [] };
      document.title = '';
    });
    const posts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          posts.push(String(input));
          routes['agent/notifications/'] = {
            ...(routes['agent/notifications/'] as object),
            unread: 0,
          };
          return new Response(JSON.stringify({ ok: true }));
        }
        return respond(String(input));
      })
    );
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const bell = await screen.findByLabelText('Notifications, 2 new');
    await waitFor(() => expect(document.title).toBe('(2) Support'));

    openMenu(bell);
    await waitFor(() =>
      expect(posts.some(p => p.endsWith('agent/notifications/seen/'))).toBe(
        true
      )
    );
    await waitFor(() => expect(document.title).toBe('Support'));
    expect(screen.getByText('Someone assigned DG-1000 to you')).toBeTruthy();

    fireEvent.click(screen.getByText('Ada replied in DG-1000'));
    expect(window.location.pathname).toBe('/support/conversations/c1/');
  });

  it('sets the filters from the sidebar, marks the entry they match and counts what is open in each', async () => {
    routes['agent/views/'] = {
      views: [],
      counts: {
        all: 4,
        mine: 1,
        unassigned: 2,
        high: 0,
        snoozed: 3,
        inboxes: { support: 4, sales: 0 },
      },
    };
    onTestFinished(() => {
      routes['agent/views/'] = { views: [] };
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const nav = await sidebar();
    const entries = () =>
      within(nav)
        .getAllByRole('button')
        .map(
          b => `${b.textContent}${b.hasAttribute('aria-current') ? ' *' : ''}`
        );
    await waitFor(() =>
      expect(entries()).toEqual([
        'All 4 *',
        'Assigned to me 1',
        'Unassigned 2',
        'High & urgent 0',
        'Snoozed 3',
        'Support 4',
        'Sales 0',
      ])
    );

    const pick = (name: RegExp) => {
      fireEvent.click(within(nav).getByRole('button', { name }));
      return [
        window.location.search,
        entries().filter(e => e.endsWith('*')),
        screen.getByRole('heading', { level: 2 }).textContent,
      ];
    };
    expect(pick(/^Assigned to me/)).toEqual([
      '?assignee=me',
      ['Assigned to me 1 *'],
      'Assigned to me',
    ]);
    expect(pick(/^Sales/)).toEqual(['?inbox=sales', ['Sales 0 *'], 'Sales']);
    expect(pick(/^Snoozed/)).toEqual([
      '?status=snoozed',
      ['Snoozed 3 *'],
      'Snoozed',
    ]);
    expect(pick(/^High/)).toEqual([
      '?priority=high',
      ['High & urgent 0 *'],
      'High & urgent',
    ]);
  });

  it('puts the views and inboxes in a menu on the title when the sidebar is hidden, and remembers that', async () => {
    vi.stubGlobal('localStorage', sessionStorage);
    onTestFinished(() => setSidebarOn(true));
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await sidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Views and inboxes' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('navigation', { name: 'Views and inboxes' })
      ).toBeNull()
    );

    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const menu = openMenu(
      await screen.findByRole('button', { name: 'All, Views and inboxes' })
    );
    fireEvent.click(within(menu).getByRole('button', { name: /^Unassigned/ }));
    expect(window.location.search).toBe('?assignee=none');
    expect(
      screen.getByRole('button', { name: 'Unassigned, Views and inboxes' })
    ).toBeTruthy();
  });

  it('says who else has the conversation open, above the reply too, and drops them once they leave', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
      routes['agent/conversations/c1/'] = original;
    });
    routes['agent/conversations/c1/'] = {
      ...(original as object),
      viewers: [
        { id: 'a2', name: 'Grace', avatarUrl: null },
        { id: 'a3', name: 'Linus', avatarUrl: null },
      ],
    };
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    expect(await screen.findByText('Grace and Linus are viewing')).toBeTruthy();
    const warning = () => document.querySelector('.sa-viewing-warning');
    expect(warning()?.getAttribute('role')).toBe('status');
    expect(warning()?.textContent).toBe(
      'Someone else on the team has this conversation open. Check they are not replying already.'
    );

    routes['agent/conversations/c1/'] = original;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    await waitFor(() =>
      expect(screen.queryByText('Grace and Linus are viewing')).toBeNull()
    );
    expect(warning()?.textContent).toBe('');
  });

  it('labels the conversation\u2019s properties above their values, unlike the inbox filters', async () => {
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const props = await screen.findByRole('group', { name: 'Properties' });
    const status = within(props).getByRole('combobox', { name: 'Status' });
    expect((status as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      'Open'
    );
    expect(within(props).getByText('Status')).toBeTruthy();
  });

  it('never renders a non-http context URL as a link', async () => {
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const context = (await screen.findByText('Captured context')).closest(
      'div'
    );
    if (!context) throw new Error('missing context card');
    expect(
      within(context).getByText('javascript:alert(1)').closest('a')
    ).toBeNull();
  });

  it('shows pasted code and captured errors as code blocks with a copy button', async () => {
    const trace = '<script>alert(1)</script>\n    at f (a.js:1:1)';
    routes['agent/conversations/c1/'] = {
      ...(original as object),
      conversation: {
        ...conversation,
        context: { errors: ['Error: <img src=x onerror=alert(2)>'] },
      },
      messages: [
        {
          id: 'm1',
          authorType: 'contact',
          body: `It broke:\n\`\`\`\n${trace}\n\`\`\``,
          internal: false,
          createdAt: new Date().toISOString(),
          agentName: null,
          contactName: 'Ada',
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    const { container } = render(
      <HelpdeskAdmin basePath="/support" locale="en" />
    );
    await screen.findByText('It broke:');
    fireEvent.click(screen.getByText('1 recent error'));

    expect(
      [...container.querySelectorAll('.code pre')].map(p => p.textContent)
    ).toEqual([trace, 'Error: <img src=x onerror=alert(2)>']);
    expect(screen.getAllByRole('button', { name: 'Copy code' })).toHaveLength(
      2
    );
    expect(container.querySelector('script, img')).toBeNull();
  });

  it('clears a sent reply when resolving it fails, so a retry cannot send it twice', async () => {
    const posts: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') posts.push(url);
        if (init?.method === 'PATCH')
          return new Response('{}', { status: 500 });
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const composer = await screen.findByRole('textbox', { name: 'Reply' });
    composer.innerHTML = 'Fixed in the next release';
    fireEvent.input(composer);

    openMenu(screen.getByRole('button', { name: 'Send options' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send and resolve' }));

    expect(
      await screen.findByText(
        'Sent, but the conversation could not be resolved.'
      )
    ).toBeTruthy();
    expect(composer.textContent).toBe('');
    expect(posts.filter(u => u.includes('/messages'))).toHaveLength(1);
  });

  it('works the queue: a reply opens the next conversation, s skips, and one a teammate has open is passed over', async () => {
    const next = (id: string, n: number, extra = {}) => ({
      ...conversation,
      id,
      reference: `DG-100${n}`,
      subject: `Conversation ${n}`,
      ...extra,
    });
    const second = next('c2', 1);
    const third = next('c3', 2, { viewers: [{ id: 'a2', name: 'Grace' }] });
    const fourth = next('c4', 3);
    routes['agent/conversations/?'] = {
      conversations: [conversation, second, third, fourth],
    };
    for (const c of [second, fourth])
      routes[`agent/conversations/${c.id}/`] = {
        ...(original as object),
        conversation: c,
      };
    onTestFinished(() => {
      routes['agent/conversations/?'] = { conversations: [conversation] };
      delete routes['agent/conversations/c2/'];
      delete routes['agent/conversations/c4/'];
      setQueueOn(false);
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    await openTray();
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Work the queue' })
    );
    fireEvent.click(await screen.findByRole('link', { name: /DG-1000/ }));
    expect(await screen.findByText('1 of 4')).toBeTruthy();

    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    reply.innerHTML = 'Fixed in the next release';
    fireEvent.input(reply);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(window.location.pathname).toBe('/support/conversations/c2/')
    );
    expect(await screen.findByText('2 of 4')).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 's' });
    await waitFor(() =>
      expect(window.location.pathname).toBe('/support/conversations/c4/')
    );
  });

  it('leaves the queue off until the agent turns it on', async () => {
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('textbox', { name: 'Reply' });
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    fireEvent.keyDown(document.body, { key: 's' });
    expect(window.location.pathname).toBe('/support/conversations/c1/');
  });

  it('keeps the unsent reply and note across navigation and a reload, and clears only what was sent', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST' && !url.includes('/typing'))
          posts.push(JSON.parse(String(init.body)));
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const type = (box: HTMLElement, text: string) => {
      box.innerHTML = text;
      fireEvent.input(box);
    };
    type(await screen.findByRole('textbox', { name: 'Reply' }), 'Half a reply');
    fireEvent.click(screen.getByRole('button', { name: 'Internal note' }));
    type(
      screen.getByRole('textbox', { name: 'Internal note' }),
      'Ask billing first'
    );

    fireEvent.click(screen.getByRole('link', { name: 'Inbox' }));
    fireEvent.click(await screen.findByRole('link', { name: /DG-1000/ }));
    expect(
      (await screen.findByRole('textbox', { name: 'Internal note' }))
        .textContent
    ).toBe('Ask billing first');

    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    expect(
      (await screen.findByRole('textbox', { name: 'Internal note' }))
        .textContent
    ).toBe('Ask billing first');
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
    const reply = screen.getByRole('textbox', { name: 'Reply' });
    expect(reply.textContent).toBe('Half a reply');

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Sent')).toBeTruthy();
    expect(reply.textContent).toBe('');
    expect(posts).toEqual([{ body: 'Half a reply', internal: false }]);

    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    expect(
      (await screen.findByRole('textbox', { name: 'Reply' })).textContent
    ).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Internal note' }));
    expect(
      screen.getByRole('textbox', { name: 'Internal note' }).textContent
    ).toBe('Ask billing first');
  });

  it('attaches a file dropped on the conversation and sends it with the reply', async () => {
    const sent: unknown[] = [];
    routes['agent/me/'] = { ...me, uploads: true };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('https://s3.test/')) return new Response(null);
        if (init?.method === 'POST' && url.includes('/attachments')) {
          const { filename } = JSON.parse(String(init.body));
          return filename === 'huge.png'
            ? new Response('{"error":"File too large"}', { status: 413 })
            : new Response(
                '{"id":"f1","upload":{"url":"https://s3.test/up","fields":{}}}',
                { status: 201 }
              );
        }
        if (init?.method === 'POST' && url.includes('/messages')) {
          sent.push(JSON.parse(String(init.body)));
          return new Response('{"id":"m2"}', { status: 201 });
        }
        return respond(url);
      })
    );
    const { createObjectURL, revokeObjectURL } = URL;
    Object.assign(URL, {
      createObjectURL: () => 'blob:shot',
      revokeObjectURL: () => {},
    });
    try {
      window.history.replaceState(null, '', '/support/conversations/c1/');
      render(<HelpdeskAdmin basePath="/support" locale="en" />);
      const composer = await screen.findByRole('textbox', { name: 'Reply' });
      expect(screen.getByRole('button', { name: 'Attach file' })).toBeTruthy();
      const drop = (name: string) =>
        fireEvent.drop(screen.getByText('The CSV export fails'), {
          dataTransfer: {
            types: ['Files'],
            files: [new File(['x'], name, { type: 'image/png' })],
          },
        });

      drop('huge.png');
      expect(
        await screen.findByText(/^The file could not be attached\./)
      ).toBeTruthy();
      expect(screen.queryByText('huge.png')).toBeNull();

      drop('shot.png');
      const staged = (await screen.findByText('shot.png')).closest('li');
      await waitFor(() =>
        expect(staged?.getAttribute('aria-busy')).toBe('false')
      );
      composer.innerHTML = 'Here it is';
      fireEvent.input(composer);
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() =>
        expect(sent).toEqual([
          { body: 'Here it is', internal: false, attachments: ['f1'] },
        ])
      );
      await waitFor(() => expect(screen.queryByText('shot.png')).toBeNull());
    } finally {
      routes['agent/me/'] = me;
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }
  });

  it('mentions a teammate picked with @ in a note and notifies only who is still named', async () => {
    const sent: unknown[] = [];
    routes['agent/agents/'] = {
      agents: [
        { id: 'a1', name: 'Agent', email: 'agent@devguard.test' },
        { id: 'a2', name: 'Bea', email: 'bea@devguard.test' },
        { id: 'a3', name: 'Cy', email: 'cy@devguard.test' },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST' && url.includes('/messages')) {
          sent.push(JSON.parse(String(init.body)));
          return new Response('{"id":"m2"}', { status: 201 });
        }
        return respond(url);
      })
    );
    try {
      window.history.replaceState(null, '', '/support/conversations/c1/');
      render(<HelpdeskAdmin basePath="/support" locale="en" />);
      await screen.findByRole('textbox', { name: 'Reply' });
      fireEvent.click(screen.getByRole('button', { name: 'Internal note' }));
      const note = screen.getByRole('textbox', { name: 'Internal note' });
      note.innerHTML = 'Ask @b';
      fireEvent.input(note);
      const list = await screen.findByRole('listbox', {
        name: 'Mention a teammate',
      });
      expect(within(list).queryByText('Agent')).toBeNull();
      fireEvent.keyDown(note, { key: 'Enter' });
      await waitFor(() => expect(note.textContent).toBe('Ask @Bea '));
      expect(screen.queryByRole('listbox')).toBeNull();
      note.innerHTML = 'Ask @Bea';
      fireEvent.input(note);
      expect(screen.queryByRole('listbox')).toBeNull();
      note.innerHTML = 'Ask @Bea and @c';
      fireEvent.input(note);
      fireEvent.mouseDown(
        await within(await screen.findByRole('listbox')).findByRole('option', {
          name: 'Cy',
        })
      );
      await waitFor(() => expect(note.textContent).toBe('Ask @Bea and @Cy '));
      note.innerHTML = 'Ask @Cy';
      fireEvent.input(note);
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() =>
        expect(sent).toEqual([
          { body: 'Ask @Cy', internal: true, notify: ['a3'] },
        ])
      );
    } finally {
      routes['agent/agents/'] = { agents: [] };
    }
  });

  it('keeps a draft when sending it fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') return new Response('{}', { status: 500 });
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const composer = await screen.findByRole('textbox', { name: 'Reply' });
    composer.innerHTML = 'Half a reply';
    fireEvent.input(composer);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Something went wrong.')).toBeTruthy();

    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    expect(
      (await screen.findByRole('textbox', { name: 'Reply' })).textContent
    ).toBe('Half a reply');
  });

  it('labels the send button while the reply is on its way', async () => {
    let finish = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return respond(String(input));
        await new Promise<void>(resolve => {
          finish = resolve;
        });
        return new Response('{}');
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const composer = await screen.findByRole('textbox', { name: 'Reply' });
    composer.innerHTML = 'On its way';
    fireEvent.input(composer);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const sending = await screen.findByRole('button', { name: 'Sending…' });
    expect((sending as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish());
    expect(await screen.findByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('offers to try again when a conversation fails to load, and loads it on retry', async () => {
    let down = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (down && url.includes('agent/conversations/c1/'))
          return new Response('{}', { status: 500 });
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const notice = await screen.findByRole('alert');
    expect(notice.textContent).toContain('This could not be loaded.');
    down = false;
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('textbox', { name: 'Reply' })).toBeTruthy();
    expect(screen.queryByText('This could not be loaded.')).toBeNull();
  });

  it('never brings back a reply that finished sending after the agent left the conversation', async () => {
    let release = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST')
          await new Promise<void>(resolve => {
            release = resolve;
          });
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const composer = await screen.findByRole('textbox', { name: 'Reply' });
    composer.innerHTML = 'Already sent';
    fireEvent.input(composer);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.click(screen.getByRole('link', { name: 'Inbox' }));
    await screen.findByRole('link', { name: /DG-1000/ });
    release();
    await waitFor(() =>
      expect(sessionStorage.getItem('helpdesk.draft.a1.c1')).toBeNull()
    );

    fireEvent.click(screen.getByRole('link', { name: /DG-1000/ }));
    expect(
      (await screen.findByRole('textbox', { name: 'Reply' })).textContent
    ).toBe('');
  });

  it('puts an AI draft in the reply and leaves the note alone', async () => {
    routes['agent/me/'] = { ...me, ai: true, aiFeatures: allAi };
    routes['agent/conversations/c1/draft'] = { text: 'Try the new export' };
    onTestFinished(() => {
      routes['agent/me/'] = me;
      delete routes['agent/conversations/c1/draft'];
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('textbox', { name: 'Reply' });
    fireEvent.click(screen.getByRole('button', { name: 'Internal note' }));
    const note = screen.getByRole('textbox', { name: 'Internal note' });
    note.innerHTML = 'Ask billing first';
    fireEvent.input(note);

    fireEvent.click(screen.getByRole('button', { name: 'Draft with AI' }));

    expect(
      (await screen.findByRole('textbox', { name: 'Reply' })).textContent
    ).toBe('Try the new export');
    fireEvent.click(screen.getByRole('button', { name: 'Internal note' }));
    expect(
      screen.getByRole('textbox', { name: 'Internal note' }).textContent
    ).toBe('Ask billing first');
  });

  it('shortens, formalises or translates what the agent wrote, in place', async () => {
    routes['agent/me/'] = { ...me, ai: true, aiFeatures: allAi };
    const posts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (String(input).endsWith('agent/conversations/c1/draft/')) {
          posts.push(JSON.parse(String(init?.body)));
          return new Response(JSON.stringify({ text: 'Bitte lesen Sie das.' }));
        }
        return respond(String(input));
      })
    );
    onTestFinished(() => {
      routes['agent/me/'] = me;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    expect(screen.queryByRole('button', { name: 'Shorten' })).toBeNull();
    reply.innerHTML = 'Please read this.';
    fireEvent.input(reply);

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Into the customer’s language',
      })
    );
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Reply' }).textContent).toBe(
        'Bitte lesen Sie das.'
      )
    );
    expect(posts).toEqual([{ mode: 'translate', text: 'Please read this.' }]);
    expect(screen.getByRole('button', { name: 'Shorten' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More formal' })).toBeTruthy();
  });

  it('never shows a draft to another agent signed in to the same browser', async () => {
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const composer = await screen.findByRole('textbox', { name: 'Reply' });
    composer.innerHTML = 'Half a reply';
    fireEvent.input(composer);
    cleanup();

    routes['agent/me/'] = { ...me, agent: { id: 'a2', name: 'Other' } };
    onTestFinished(() => {
      routes['agent/me/'] = me;
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    expect(
      (await screen.findByRole('textbox', { name: 'Reply' })).textContent
    ).toBe('');
  });

  it('still sends when the browser blocks storage', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const composer = await screen.findByRole('textbox', { name: 'Reply' });
    composer.innerHTML = 'Fixed in the next release';
    fireEvent.input(composer);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Sent')).toBeTruthy();
    expect(composer.textContent).toBe('');
  });

  it('filters the inbox by a tag on a row and keeps it across other filters', async () => {
    const lists: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.includes('agent/conversations/?')) lists.push(url);
        return respond(url);
      })
    );
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Filter by tag: billing' })
    );
    expect(window.location.search).toContain('tag=billing');
    // A filter set elsewhere leaves the tray shut and counts on its button.
    const tray = screen.getByRole('button', { name: 'Filters, 1' });
    expect(tray.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(tray);
    expect(
      (screen.getByRole('combobox', { name: 'Tag' }) as HTMLInputElement).value
    ).toBe('billing');

    fireEvent.change(screen.getByRole('combobox', { name: 'Status' }), {
      target: { value: 'pending' },
    });
    expect(window.location.search).toContain('tag=billing');
    await waitFor(() => {
      const query = new URL(lists.at(-1) ?? '', 'http://x.test').searchParams;
      expect([query.get('status'), query.get('tag')]).toEqual([
        'pending',
        'billing',
      ]);
    });
    expect(window.location.pathname).toBe('/support/conversations/');
  });

  it('adds the tags typed under the title and removes one by its chip', async () => {
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PATCH')
          patches.push(JSON.parse(String(init.body)));
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const tags = await screen.findByRole('group', { name: 'Tags' });
    expect(within(tags).getByText('billing')).toBeTruthy();

    fireEvent.click(within(tags).getByRole('button', { name: 'Add tag' }));
    const input = within(tags).getByRole('combobox', { name: 'Add tag' });
    fireEvent.change(input, { target: { value: 'Refunds, BILLING,' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(patches).toEqual([{ tags: ['billing', 'refunds'] }])
    );

    fireEvent.click(
      within(tags).getByRole('button', { name: 'Remove tag billing' })
    );
    await waitFor(() => expect(patches.at(-1)).toEqual({ tags: [] }));
  });

  it('shows the saved tags and an error when saving them fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PATCH')
          return new Response(JSON.stringify({ error: 'invalid' }), {
            status: 400,
          });
        const url = String(input);
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const tags = await screen.findByRole('group', { name: 'Tags' });
    fireEvent.click(within(tags).getByRole('button', { name: 'Add tag' }));
    const input = within(tags).getByRole('combobox', { name: 'Add tag' });
    fireEvent.change(input, { target: { value: 'refunds' } });
    fireEvent.blur(input);

    expect(await screen.findByText('Something went wrong.')).toBeTruthy();
    expect(
      within(tags)
        .getAllByText(/./, { selector: '.sa-tag-chip' })
        .map(chip => chip.textContent)
    ).toEqual(['billing']);
  });

  it('snoozes a conversation until tomorrow morning and says until when', async () => {
    const patches: Record<string, unknown>[] = [];
    let snoozedUntil: string | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PATCH') {
          const body = JSON.parse(String(init.body));
          patches.push(body);
          snoozedUntil = body.snoozedUntil;
        }
        if (url.includes('agent/conversations/c1/')) {
          const detail = original as { conversation: object };
          return new Response(
            JSON.stringify({
              ...detail,
              conversation: {
                ...detail.conversation,
                status: snoozedUntil ? 'pending' : 'open',
                snoozedUntil,
              },
            })
          );
        }
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const select = await screen.findByRole('combobox', { name: 'Snooze' });
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);

    fireEvent.change(select, { target: { value: 'tomorrow' } });

    await waitFor(() =>
      expect(
        (select as HTMLSelectElement).selectedOptions[0]?.textContent
      ).toBe(`Snoozed until ${formatSnooze(tomorrow, 'en')}`)
    );
    expect(patches).toEqual([{ snoozedUntil: tomorrow.toISOString() }]);

    fireEvent.change(select, { target: { value: 'off' } });
    await waitFor(() =>
      expect(
        (select as HTMLSelectElement).selectedOptions[0]?.textContent
      ).toBe('Snooze')
    );
    expect(patches.at(-1)).toEqual({ snoozedUntil: null });
  });

  it('snoozes until a picked time, opened with the z key', async () => {
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PATCH')
          patches.push(JSON.parse(String(init.body)));
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    // z is pressed in the first moment the select is in the page, before
    // React runs the passive effects of the commit that added it.
    const select = await new Promise<HTMLElement>(resolve => {
      const observer = new MutationObserver(() => {
        const shown = document.querySelector<HTMLElement>(
          'select[aria-label="Snooze"]'
        );
        if (!shown) return;
        observer.disconnect();
        fireEvent.keyDown(document.body, { key: 'z' });
        resolve(shown);
      });
      onTestFinished(() => observer.disconnect());
      observer.observe(document.body, { childList: true, subtree: true });
      render(<HelpdeskAdmin basePath="/support" locale="en" />);
    });
    expect(document.activeElement).toBe(select);

    fireEvent.change(select, { target: { value: 'pick' } });
    const input = screen.getByLabelText('Snooze until') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    const until = new Date();
    until.setDate(until.getDate() + 3);
    until.setHours(10, 15, 0, 0);
    const value = new Date(until.getTime() - until.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 16);
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }));

    await waitFor(() =>
      expect(screen.queryByLabelText('Snooze until')).toBeNull()
    );
    expect(patches).toEqual([{ snoozedUntil: until.toISOString() }]);
  });

  it('says so when the server refuses a snooze and keeps the conversation awake', async () => {
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patches.push(JSON.parse(String(init.body)));
          return new Response(JSON.stringify({ error: 'invalid' }), {
            status: 400,
          });
        }
        const url = String(input);
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const select = await screen.findByRole('combobox', { name: 'Snooze' });

    fireEvent.change(select, { target: { value: 'tomorrow' } });

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Snoozing failed. Nothing changed.'
    );
    expect(patches).toHaveLength(1);
    expect((select as HTMLSelectElement).selectedOptions[0]?.textContent).toBe(
      'Snooze'
    );
  });

  it('marks the section it is in and scrolls that tab into the rail', async () => {
    // jsdom has no layout, so the method the rail calls does not exist there.
    const scrollIntoView = vi.fn();
    const absent = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = absent;
    });
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    const nav = await screen.findByRole('navigation', { name: 'Sections' });
    const current = within(nav).getByRole('button', { current: 'page' });
    expect(current.textContent).toBe('Settings');
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());

    fireEvent.click(within(nav).getByRole('button', { name: 'Deals' }));
    expect(
      within(nav).getByRole('button', { current: 'page' }).textContent
    ).toBe('Deals');
  });

  it('offers to set yourself away in the rail, and in the inbox sidebar when the host hides the rail', async () => {
    const { unmount } = render(
      <HelpdeskAdmin basePath="/support" locale="en" />
    );
    await screen.findByRole('link', { name: /DG-1000/ });
    const away = screen.getByRole('button', { name: 'Set away…' });
    expect(away.closest('.sa-rail')).toBeTruthy();
    unmount();

    render(<HelpdeskAdmin basePath="/support" locale="en" nav={false} />);
    await screen.findByRole('link', { name: /DG-1000/ });
    expect(screen.queryByRole('navigation', { name: 'Sections' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Set away…' }).closest('.sa-side')
    ).toBeTruthy();
  });

  it('asks reply or note before the text, and hints at canned replies in the empty reply', async () => {
    window.history.replaceState(null, '', '/support/conversations/c1/');
    const { container } = render(
      <HelpdeskAdmin basePath="/support" locale="en" />
    );
    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    const composer = container.querySelector('.sa-composer') as HTMLElement;
    const first = composer.querySelector(
      'button, input, select, textarea, [contenteditable="true"]'
    );
    expect(first?.textContent).toBe('Reply');
    expect(first?.getAttribute('aria-pressed')).toBe('true');
    expect(reply.dataset.placeholder).toBe('Type / for canned replies');

    fireEvent.click(
      within(composer).getByRole('button', { name: 'Internal note' })
    );
    expect(
      (await screen.findByRole('textbox', { name: 'Internal note' })).dataset
        .placeholder
    ).toContain('Only your team sees internal notes.');
  });

  it('says so when saving the settings fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          return new Response('{}', { status: 400 });
        }
        const url = String(input);
        if (url.includes('agent/settings')) {
          return new Response(JSON.stringify({ confirmation: {} }));
        }
        if (url.includes('agent/agents')) {
          return new Response(JSON.stringify({ agents: [] }));
        }
        return new Response(JSON.stringify(me));
      })
    );
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const form = (
      await screen.findByRole('heading', {
        name: 'Confirmation after a first message',
      })
    ).closest('form') as HTMLElement;

    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await within(form).findByText('Something went wrong.')).toBeTruthy();
  });

  it('edits the confirmation one language at a time and saves them all', async () => {
    const puts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          puts.push(JSON.parse(String(init.body)));
          return new Response('{"ok":true}');
        }
        const url = String(input);
        if (url.includes('agent/settings'))
          return new Response(
            JSON.stringify({ confirmation: { en: 'Thanks!' }, recipients: [] })
          );
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const form = (
      await screen.findByRole('heading', {
        name: 'Confirmation after a first message',
      })
    ).closest('form') as HTMLElement;
    expect(within(form).getAllByRole('textbox')).toHaveLength(1);
    await waitFor(() =>
      expect(
        (
          within(form).getByRole('textbox', {
            name: 'English',
          }) as HTMLTextAreaElement
        ).value
      ).toBe('Thanks!')
    );

    fireEvent.click(within(form).getByRole('button', { name: 'Deutsch' }));
    expect(within(form).getAllByRole('textbox')).toHaveLength(1);
    fireEvent.change(within(form).getByRole('textbox', { name: 'Deutsch' }), {
      target: { value: 'Danke!' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(puts).toEqual([{ confirmation: { en: 'Thanks!', de: 'Danke!' } }])
    );
  });

  describe('the notice in Settings', () => {
    const stored = {
      enabled: false,
      until: null,
      inboxes: ['sales'],
      title: { en: 'Maintenance' },
      text: {},
    };
    const openNotice = async (
      notice: object | null,
      stored: () => Promise<void> = async () => {}
    ) => {
      const puts: { notice: object }[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
          if (init?.method === 'PUT') {
            puts.push(JSON.parse(String(init.body)));
            await stored();
            return new Response('{"ok":true}');
          }
          const url = String(input);
          return url.includes('agent/settings')
            ? new Response(JSON.stringify({ confirmation: {}, notice }))
            : respond(url);
        })
      );
      window.history.replaceState(null, '', '/support/settings/');
      render(<HelpdeskAdmin basePath="/support" locale="en" />);
      const heading = await screen.findByRole('heading', {
        name: 'Notice before a message',
      });
      const card = within(heading.closest('form') as HTMLElement);
      return {
        puts,
        card,
        tick: (name: string) =>
          fireEvent.click(card.getByRole('checkbox', { name })),
        write: (text: string) => {
          const box = card.getByRole('textbox', { name: 'Text' });
          box.textContent = text;
          fireEvent.input(box);
        },
        save: () => fireEvent.click(card.getByRole('button', { name: 'Save' })),
      };
    };

    it('saves a version per language, the inboxes and the end, and then says until when it shows', async () => {
      const { puts, card, tick, write, save } = await openNotice(null);
      expect(card.getByText('Not showing')).toBeTruthy();
      fireEvent.change(card.getByRole('textbox', { name: 'Title' }), {
        target: { value: 'Maintenance tonight' },
      });
      fireEvent.click(card.getByRole('button', { name: 'Deutsch' }));
      write('Heute ab 22 Uhr.');
      fireEvent.change(card.getByLabelText('Show until (optional)'), {
        target: { value: '2099-05-04T22:30' },
      });
      tick('Support');
      tick('Show in the widget');
      save();
      await card.findByText('Showing until Mon 4 May, 22:30');
      expect(puts).toEqual([
        {
          notice: {
            enabled: true,
            until: new Date('2099-05-04T22:30').toISOString(),
            inboxes: ['sales'],
            title: { en: 'Maintenance tonight' },
            text: { de: 'Heute ab 22 Uhr.' },
          },
        },
      ]);
    });

    it('stores every inbox ticked as no list, so an inbox added later is in it', async () => {
      const { puts, card, tick, save } = await openNotice(stored);
      tick('Support');
      tick('Show in the widget');
      save();
      await card.findByText('Showing now');
      expect(puts).toMatchObject([{ notice: { inboxes: [], enabled: true } }]);
    });

    it('asks for an inbox when the only one it was for is gone, rather than showing it in the one left', async () => {
      routes['agent/me/'] = { ...me, inboxes: ['support'] };
      onTestFinished(() => {
        routes['agent/me/'] = me;
      });
      const { puts, card, tick, save } = await openNotice({
        ...stored,
        enabled: true,
      });
      expect(card.getByText('Not showing')).toBeTruthy();
      save();
      expect(card.getByRole('alert').textContent).toBe(
        'Choose at least one inbox.'
      );
      expect(puts).toEqual([]);

      tick('Support');
      save();
      await card.findByText('Showing now');
      expect(puts).toMatchObject([{ notice: { inboxes: [] } }]);
    });

    it('keeps what is typed while a save is on its way', async () => {
      let arrive = () => {};
      const { puts, card, save } = await openNotice(
        { ...stored, enabled: true },
        () =>
          new Promise(resolve => {
            arrive = resolve;
          })
      );
      const title = () =>
        card.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
      fireEvent.change(title(), { target: { value: 'Maintenance at ten' } });
      save();
      fireEvent.change(title(), { target: { value: 'Maintenance at eleven' } });
      arrive();
      await card.findByText('Saved');
      expect(title().value).toBe('Maintenance at eleven');
      expect(puts).toMatchObject([
        { notice: { title: { en: 'Maintenance at ten' } } },
      ]);
    });

    it('leaves an end nobody edited as it is, in the hour that comes twice too', async () => {
      const zone = process.env.TZ;
      process.env.TZ = 'America/New_York';
      onTestFinished(() => {
        process.env.TZ = zone;
      });
      // The second 01:30 of that night; the first is an hour earlier.
      const until = '2027-11-07T06:30:00.000Z';
      const { puts, card, save } = await openNotice({ ...stored, until });
      const end = card.getByLabelText(
        'Show until (optional)'
      ) as HTMLInputElement;
      expect(end.value).toBe('2027-11-07T01:30');
      save();
      await waitFor(() => expect(puts).toMatchObject([{ notice: { until } }]));

      fireEvent.change(end, { target: { value: '2027-11-07T04:00' } });
      save();
      await waitFor(() =>
        expect(puts[1]).toMatchObject({
          notice: { until: '2027-11-07T09:00:00.000Z' },
        })
      );
    });

    it('says when a notice has ended', async () => {
      const { card } = await openNotice({
        ...stored,
        enabled: true,
        until: new Date('2020-05-04T22:30').toISOString(),
      });
      expect(card.getByText('Ended Mon 4 May, 22:30')).toBeTruthy();
    });

    it('saves nothing without an inbox, without words, or with a text over the limit, whose language it opens', async () => {
      const { puts, card, tick, write, save } = await openNotice(stored);
      tick('Sales');
      save();
      expect(card.getByRole('alert').textContent).toBe(
        'Choose at least one inbox.'
      );
      tick('Sales');

      fireEvent.click(card.getByRole('button', { name: 'Deutsch' }));
      write('x'.repeat(1001));
      fireEvent.click(card.getByRole('button', { name: /English/ }));
      save();
      expect(card.getByRole('alert').textContent).toMatch(/up to 1000/);
      expect(
        card
          .getByRole('button', { name: /Deutsch/ })
          .getAttribute('aria-pressed')
      ).toBe('true');
      write('');

      fireEvent.click(card.getByRole('button', { name: /English/ }));
      fireEvent.change(card.getByRole('textbox', { name: 'Title' }), {
        target: { value: ' ' },
      });
      tick('Show in the widget');
      save();
      expect(card.getByRole('alert').textContent).toBe(
        'Write a title or a text first.'
      );
      expect(puts).toEqual([]);
    });
  });

  it('adds and removes the days the team is closed, and saves them in date order', async () => {
    const puts: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          puts.push(JSON.parse(String(init.body)));
          return new Response('{"ok":true}');
        }
        const url = String(input);
        if (url.includes('agent/settings'))
          return new Response(
            JSON.stringify({
              confirmation: {},
              recipients: [],
              closed: [{ date: '2026-12-25', name: 'Christmas Day' }],
            })
          );
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const form = (
      await screen.findByRole('heading', { name: 'Closed days' })
    ).closest('form') as HTMLElement;
    expect(within(form).getByText(/Christmas Day/)).toBeTruthy();

    fireEvent.change(within(form).getByLabelText('Date'), {
      target: { value: '2026-12-24' },
    });
    fireEvent.change(within(form).getByLabelText('Name (optional)'), {
      target: { value: 'Christmas Eve' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Add day' }));
    fireEvent.change(within(form).getByLabelText('Date'), {
      target: { value: '2027-01-01' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Add day' }));
    const removes = within(form).getAllByRole('button', { name: 'Remove' });
    fireEvent.click(removes[1] as HTMLElement);
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(puts).toEqual([
        {
          closed: [
            { date: '2026-12-24', name: 'Christmas Eve' },
            { date: '2027-01-01' },
          ],
        },
      ])
    );
  });

  it('sends new-request emails to the team members picked, or back to everyone', async () => {
    const puts: unknown[] = [];
    let recipients: string[] = [];
    routes['agent/agents/'] = {
      agents: [
        { id: 'a1', name: 'Agent', email: 'agent@example.test', role: 'agent' },
        { id: 'a2', name: 'Bea', email: 'bea@example.test', role: 'agent' },
        { id: 'a3', name: 'Nomail', email: null, role: 'agent' },
      ],
    };
    onTestFinished(() => {
      routes['agent/agents/'] = { agents: [] };
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          const body = JSON.parse(String(init.body));
          puts.push(body);
          recipients = body.recipients ?? recipients;
          return new Response('{"ok":true}');
        }
        const url = String(input);
        if (url.includes('agent/settings'))
          return new Response(JSON.stringify({ confirmation: {}, recipients }));
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const form = (
      await screen.findByRole('heading', {
        name: 'Who gets emails about new requests',
      })
    ).closest('form') as HTMLElement;
    expect(
      (
        within(form).getByRole('radio', {
          name: 'Everyone who opened the helpdesk in the last 30 days',
        }) as HTMLInputElement
      ).checked
    ).toBe(true);

    fireEvent.click(
      within(form).getByRole('radio', { name: 'Only these team members' })
    );
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(
      await within(form).findByText('Choose at least one team member.')
    ).toBeTruthy();
    expect(puts).toEqual([]);
    expect(
      within(form).getByRole('checkbox', { name: /Nomail/ })
    ).toHaveProperty('disabled', true);

    fireEvent.click(within(form).getByRole('checkbox', { name: 'Bea' }));
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(puts).toEqual([{ recipients: ['a2'] }]));

    fireEvent.click(
      within(form).getByRole('radio', {
        name: 'Everyone who opened the helpdesk in the last 30 days',
      })
    );
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(puts).toEqual([{ recipients: ['a2'] }, { recipients: [] }])
    );
  });

  it('reloads the inbox for a change on the stream, not for someone typing', async () => {
    const encoder = new TextEncoder();
    let push: (text: string) => void = () => {};
    let lists = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.includes('agent/events')) {
          return new Response(
            new ReadableStream({
              start(controller) {
                push = text => controller.enqueue(encoder.encode(text));
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } }
          );
        }
        if (url.includes('agent/me/'))
          return new Response(JSON.stringify({ ...me, realtime: true }));
        if (url.includes('agent/conversations/?')) lists += 1;
        return respond(url);
      })
    );
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText(/Export broken/);
    await waitFor(() => expect(lists).toBeGreaterThan(0));
    const before = lists;
    const send = (kind: string) =>
      act(async () => {
        push(
          `event: change\ndata: ${JSON.stringify({ conversationId: 'c1', kind })}\n\n`
        );
      });

    await send('typing');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(lists).toBe(before);

    await send('message');
    await waitFor(() => expect(lists).toBe(before + 1));
  });

  it('keeps an open conversation and its unsent reply when a refresh fails', async () => {
    let failing = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (failing && url.includes('agent/conversations/c1/'))
          return new Response('{}', { status: 503 });
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    reply.innerHTML = 'Half a reply';
    fireEvent.input(reply);

    failing = true;
    act(() => {
      window.dispatchEvent(
        new CustomEvent(HELPDESK_REMOTE, {
          detail: { conversationId: 'c1', kind: 'message' },
        })
      );
    });
    expect(
      await screen.findByText(
        'Could not refresh. Showing what was loaded last.',
        {},
        { timeout: 2000 }
      )
    ).toBeTruthy();
    expect(screen.queryByText('This could not be loaded.')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Reply' }).textContent).toBe(
      'Half a reply'
    );

    failing = false;
    act(() => {
      window.dispatchEvent(
        new CustomEvent(HELPDESK_REMOTE, {
          detail: { conversationId: 'c1', kind: 'message' },
        })
      );
    });
    await waitFor(() =>
      expect(
        screen.queryByText('Could not refresh. Showing what was loaded last.')
      ).toBeNull()
    );
  });

  it('shows the AI settings only when the host configured an AI', async () => {
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('heading', { name: 'Team' });
    expect(screen.queryByRole('heading', { name: 'AI' })).toBeNull();
  });

  it('turns an AI feature off for the team and refreshes what the agent sees', async () => {
    const calls: { url: string; body?: unknown }[] = [];
    let current = { ...allAi };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        calls.push({
          url,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        if (init?.method === 'PUT') {
          current = { ...current, ...JSON.parse(String(init.body)).ai };
          return new Response('{"ok":true}');
        }
        if (url.includes('agent/settings/'))
          return new Response(
            JSON.stringify({ confirmation: {}, ai: current })
          );
        if (url.includes('agent/me/'))
          return new Response(
            JSON.stringify({ ...me, ai: true, aiFeatures: current })
          );
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const form = (await screen.findByRole('heading', { name: 'AI' })).closest(
      'form'
    ) as HTMLElement;
    const draft = within(form).getByRole('checkbox', {
      name: 'Draft a reply (Draft with AI)',
    }) as HTMLInputElement;
    expect(draft.checked).toBe(true);
    fireEvent.click(draft);
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(calls.find(c => c.body)?.body).toEqual({
        ai: { ...allAi, draft: false },
      })
    );
    const saved = calls.findIndex(c => c.body);
    await waitFor(() =>
      expect(
        calls.slice(saved + 1).some(c => c.url.includes('agent/me/'))
      ).toBe(true)
    );
  });

  it('leaves out the AI buttons the team turned off', async () => {
    routes['agent/me/'] = {
      ...me,
      ai: true,
      aiFeatures: { ...allAi, draft: false },
    };
    onTestFinished(() => {
      routes['agent/me/'] = me;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    reply.innerHTML = 'Please read this.';
    fireEvent.input(reply);
    expect(await screen.findByRole('button', { name: 'Shorten' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Draft with AI' })).toBeNull();
  });

  it('pages the audit log 25 entries at a time, and hides its tab from who may not read it', async () => {
    const at = Date.now();
    const all = Array.from({ length: 30 }, (_, i) => ({
      id: `e${String(i).padStart(2, '0')}`,
      agentId: `a${i}`,
      agentName: `Agent ${i}`,
      action: 'POST canned',
      target: null,
      targetName: null,
      targetReference: null,
      data: {},
      createdAt: new Date(at - i * 3_600_000).toISOString(),
    }));
    const requested: URLSearchParams[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = new URL(String(input), 'http://x.test');
        if (url.pathname.includes('agent/audit')) {
          requested.push(url.searchParams);
          const id = url.searchParams.get('beforeId');
          const from = id ? all.findIndex(e => e.id === id) + 1 : 0;
          const limit = Number(url.searchParams.get('limit'));
          return new Response(
            JSON.stringify({ entries: all.slice(from, from + limit) })
          );
        }
        return respond(String(input));
      })
    );
    window.history.replaceState(null, '', '/support/audit/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const log = (
      await screen.findByRole('heading', { name: 'Audit log' })
    ).closest('.sa-audit') as HTMLElement;
    const names = () =>
      Array.from(log.querySelectorAll('.sa-audit-entry strong')).map(
        el => el.textContent
      );
    await waitFor(() => expect(names()).toHaveLength(25));
    expect(names()[0]).toBe('Agent 0');
    expect(within(log).getByRole('button', { name: 'Newer' })).toHaveProperty(
      'disabled',
      true
    );

    fireEvent.click(within(log).getByRole('button', { name: 'Older' }));
    await waitFor(() =>
      expect(names()).toEqual([25, 26, 27, 28, 29].map(i => `Agent ${i}`))
    );
    expect(Object.fromEntries(requested.at(-1) ?? [])).toMatchObject({
      limit: '26',
      beforeId: 'e24',
      before: all[24]?.createdAt,
    });
    expect(within(log).getByRole('button', { name: 'Older' })).toHaveProperty(
      'disabled',
      true
    );

    fireEvent.click(within(log).getByRole('button', { name: 'Newer' }));
    await waitFor(() => expect(names()[0]).toBe('Agent 0'));
    expect(screen.getByRole('button', { name: 'Audit log' })).toBeTruthy();
  });

  it('leaves the audit log out of the sections for an agent who may not read it', async () => {
    routes['agent/me/'] = { ...me, auditLog: false };
    onTestFinished(() => {
      routes['agent/me/'] = me;
    });
    window.history.replaceState(null, '', '/support/audit/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('button', { name: 'Settings' });
    expect(screen.queryByRole('button', { name: 'Audit log' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Audit log' })).toBeNull();
  });

  it('groups the audit log by day and by what one agent changed together', async () => {
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    const at = (minutes: number) =>
      new Date(noon.getTime() - minutes * 60_000).toISOString();
    const entry = (
      id: string,
      minutes: number,
      action: string,
      more: Record<string, unknown> = {}
    ) => ({
      id,
      agentId: 'a1',
      agentName: 'Agent',
      action,
      target: 'c1',
      targetName: 'Export broken',
      targetReference: 'DG-1000',
      data: {},
      createdAt: at(minutes),
      ...more,
    });
    const requested: string[] = [];
    routes['agent/audit/'] = {
      entries: [
        entry('e1', 1, 'PATCH conversations/:id', {
          data: { fields: ['status'] },
        }),
        entry('e2', 3, 'POST conversations/:id/messages', {
          data: { fields: ['body', 'internal'] },
        }),
        entry('e3', 5, 'PATCH conversations/:id', {
          data: { fields: ['assigneeId'] },
        }),
        entry('e4', 10, 'POST canned', {
          agentId: 'a2',
          agentName: 'Bea',
          target: null,
          targetName: null,
          targetReference: null,
        }),
        entry('e5', 24 * 60, 'DELETE contacts/:id', {
          target: 'p1',
          targetName: null,
          targetReference: null,
        }),
      ],
    };
    routes['agent/agents/'] = {
      agents: [
        { id: 'a1', name: 'Agent', email: null, role: 'agent' },
        { id: 'a2', name: 'Bea', email: null, role: 'agent' },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        requested.push(String(input));
        return respond(String(input));
      })
    );
    onTestFinished(() => {
      routes['agent/audit/'] = { entries: [] };
      routes['agent/agents/'] = { agents: [] };
    });
    window.history.replaceState(null, '', '/support/audit/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    const log = (
      await screen.findByRole('heading', { name: 'Audit log' })
    ).closest('.sa-audit') as HTMLElement;
    await within(log).findByText('Added a canned reply');
    expect(
      Array.from(log.querySelectorAll('.sa-audit-day')).map(h => h.textContent)
    ).toEqual(['Today', 'Yesterday']);
    const rows = Array.from(log.querySelectorAll('.sa-audit-entry')).map(
      section =>
        Array.from(
          section.querySelectorAll(':scope > .sa-toolbar > *, :scope > p')
        )
          .map(el => el.textContent)
          .slice(0, 4)
    );
    const time = expect.stringMatching(/^\d\d:\d\d [AP]M/);
    expect(rows).toEqual([
      [
        time,
        'Agent',
        'Changed a conversation ×2 · Wrote a reply or note',
        'DG-1000 Export broken',
      ],
      [time, 'Bea', 'Added a canned reply'],
      [time, 'Agent', 'Erased a contact'],
    ]);
    const first = log.querySelector('.sa-audit-entry') as HTMLElement;
    expect(
      within(first)
        .getByRole('link', { name: 'DG-1000 Export broken' })
        .getAttribute('href')
    ).toBe('/support/conversations/c1/');
    expect(within(first).getByText(/^Fields:/).textContent).toBe(
      'Fields: Status, Body, Internal, Assignee'
    );
    expect(within(first).getByText('3 changes')).toBeTruthy();

    fireEvent.change(
      within(log).getByRole('combobox', { name: 'Team member' }),
      {
        target: { value: 'a2' },
      }
    );
    await waitFor(() =>
      expect(
        requested.some(
          u => new URL(u, 'http://x.test').searchParams.get('agentId') === 'a2'
        )
      ).toBe(true)
    );
  });

  it('removes a former teammate from the team, never the agent themselves', async () => {
    let team = [
      { id: 'a1', name: 'Agent', email: 'agent@example.test' },
      { id: 'a2', name: 'Former', email: 'former@example.test' },
    ];
    const removed: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'DELETE') {
          const id = url.match(/agent\/agents\/([^/]+)/)?.[1] ?? '';
          removed.push(id);
          team = team.filter(a => a.id !== id);
          return new Response('{"ok":true}');
        }
        if (url.includes('agent/settings')) {
          return new Response(JSON.stringify({ confirmation: {} }));
        }
        if (url.includes('agent/agents')) {
          return new Response(JSON.stringify({ agents: team }));
        }
        return new Response(JSON.stringify(me));
      })
    );
    window.history.replaceState(null, '', '/support/settings/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    // The audit log's filter names the team too.
    expect(
      await screen.findByText('Former', { ignore: 'option' })
    ).toBeTruthy();
    const removeButtons = screen.getAllByRole('button', { name: 'Remove' });
    expect(removeButtons).toHaveLength(1);
    fireEvent.click(removeButtons[0] as HTMLElement);
    expect(removed).toEqual([]);
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove and unassign?' })
    );

    await vi.waitFor(() =>
      expect(screen.queryByText('Former', { ignore: 'option' })).toBeNull()
    );
    expect(removed).toEqual(['a2']);
  });

  it('marks a customer message nobody proved, and names an automatic reply', async () => {
    routes['agent/conversations/c1/'] = {
      ...(routes['agent/conversations/c1/'] as object),
      messages: [
        {
          id: 'm1',
          authorType: 'contact',
          body: 'Typed into the form',
          internal: false,
          verified: false,
          createdAt: new Date().toISOString(),
          agentName: null,
          contactName: 'Ada',
        },
        {
          id: 'm2',
          authorType: 'system',
          body: 'I am out of office, see [my calendar](https://evil.test/c)',
          internal: true,
          verified: null,
          createdAt: new Date().toISOString(),
          agentName: null,
          contactName: null,
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    const typed = (await screen.findByText('Typed into the form')).closest(
      'article'
    );
    expect(typed?.querySelector('header')?.textContent).toContain('Unverified');
    const auto = screen.getByText('my calendar').closest('article');
    expect(auto?.querySelector('header')?.textContent).toContain(
      'Automatic reply'
    );
    expect(auto?.textContent).toContain('(evil.test)');
  });

  it('interleaves the conversation events with the messages as one line each', async () => {
    const at = (minute: number) =>
      new Date(Date.UTC(2026, 8, 1, 9, minute)).toISOString();
    const event = (
      minute: number,
      kind: string,
      data: Record<string, unknown> = {},
      agent: string | null = 'a2'
    ) => ({
      id: `e${minute}`,
      kind,
      data,
      agentId: agent,
      agentName: agent === 'a2' ? 'Grace' : null,
      createdAt: at(minute),
    });
    const until = at(50);
    routes['agent/agents/'] = {
      agents: [{ id: 'a2', name: 'Grace', email: 'grace@devguard.test' }],
    };
    routes['agent/conversations/c1/'] = {
      ...(original as object),
      participants: [{ id: 'p2', name: 'Bob', email: 'bob@example.test' }],
      messages: [
        {
          id: 'm1',
          authorType: 'contact',
          body: 'The CSV export fails',
          internal: false,
          verified: true,
          createdAt: at(0),
          agentName: null,
          contactName: 'Ada',
        },
        {
          id: 'm2',
          authorType: 'agent',
          body: 'Looking into it',
          internal: false,
          verified: null,
          createdAt: at(5),
          agentName: 'Grace',
          contactName: null,
        },
      ],
      events: [
        event(
          1,
          'email.sent',
          { kind: 'agent-new', to: ['grace@devguard.test'] },
          null
        ),
        event(2, 'assigneeId', { from: null, to: 'a2' }),
        event(2, 'status', { from: 'open', to: 'pending' }),
        event(6, 'tags', { from: ['billing'], to: ['vip'] }),
        event(7, 'snoozedUntil', { from: null, to: until }),
        event(8, 'status', { from: 'pending', to: 'open' }, null),
        event(9, 'reopened', {}, null),
        event(10, 'participant.added', { contactId: 'p2' }),
        event(10, 'mentioned', { agentIds: ['a2', 'gone'] }),
        event(11, 'priority', { from: 'normal', to: 'urgent' }, 'gone'),
        event(12, 'mystery'),
        event(
          13,
          'snoozedUntil',
          { from: until, to: null, by: 'customer' },
          null
        ),
        event(
          13,
          'status',
          { from: 'pending', to: 'resolved', by: 'customer' },
          null
        ),
      ],
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
      routes['agent/agents/'] = { agents: [] };
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    const { container } = render(
      <HelpdeskAdmin basePath="/support" locale="en" />
    );
    await screen.findByText('Grace assigned this to Grace');

    const thread = [
      ...container.querySelectorAll('.sa-thread > article, .sa-thread > p'),
    ].map(el =>
      el.tagName === 'P'
        ? (el.firstChild?.textContent ?? '')
        : (el.querySelector('.sa-msg-body')?.textContent ?? '')
    );
    expect(thread).toEqual([
      'The CSV export fails',
      'New-conversation email sent to grace@devguard.test',
      'Grace assigned this to Grace',
      'Grace set the status to Waiting on customer',
      'Looking into it',
      'Grace added tags: vip · Grace removed tags: billing',
      `Grace snoozed this until ${formatSnooze(until, 'en')}`,
      'Status changed to Open',
      'A customer reply reopened this',
      'Grace added Bob',
      'Grace mentioned Grace, A former agent',
      'A former agent set the priority to Urgent',
      'The customer marked this resolved',
    ]);
  });

  it.each([
    ['/support/conversations/', 'agent/conversations/?', '.sa-rows > li', 6],
    ['/support/conversations/c1/', 'agent/conversations/c1/', '.sa-msg', 3],
    ['/support/contacts/', 'agent/contacts/', 'thead th', 6],
    ['/support/companies/', 'agent/companies/', 'thead th', 4],
    ['/support/contacts/p1/', 'agent/contacts/p1/', '.sa-summary', 1],
    ['/support/companies/o1/', 'agent/companies/o1/', '.sa-summary', 0],
  ])(
    'shows %s as a busy skeleton of the page until it loads',
    async (path, pending, shape, count) => {
      vi.stubGlobal(
        'fetch',
        vi.fn((input: string) => {
          const url = String(input);
          if (url.includes(pending)) return new Promise(() => {});
          if (url.includes('agent/me/'))
            return Promise.resolve(new Response(JSON.stringify(me)));
          // The inbox list stays mounted beside an open conversation.
          if (url.includes('agent/conversations/?'))
            return Promise.resolve(
              new Response(JSON.stringify({ conversations: [] }))
            );
          return Promise.resolve(new Response('{}'));
        })
      );
      window.history.replaceState(null, '', path);
      const { container } = render(
        <HelpdeskAdmin basePath="/support" locale="en" />
      );

      // The inbox list beside an open conversation is busy for a moment too.
      const busy = await vi.waitFor(() => {
        const found = container.querySelectorAll('[aria-busy="true"]');
        if (found.length !== 1) throw new Error(`${found.length} busy`);
        return found[0] as Element;
      });
      expect(busy.textContent).toBe('Loading…');
      expect(container.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
      expect(busy.querySelectorAll(shape)).toHaveLength(count);
    }
  );

  it.each([
    '/support/contacts/',
    '/support/companies/',
    '/support/contacts/p1/',
    '/support/companies/o1/',
  ])(
    'replaces the skeleton of %s with a retry notice when loading fails',
    async path => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string) =>
          String(input).includes('agent/me/')
            ? new Response(JSON.stringify(me))
            : new Response('{}', { status: 500 })
        )
      );
      window.history.replaceState(null, '', path);
      const { container } = render(
        <HelpdeskAdmin basePath="/support" locale="en" />
      );

      expect(await screen.findByText('This could not be loaded.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    }
  );

  it('keeps an unhandled action failure on screen under a host router', async () => {
    render(
      <HelpdeskAdmin
        basePath="/support"
        locale="en"
        location={{ pathname: '/support/conversations/', search: '' }}
      />
    );
    await screen.findByRole('link', { name: /DG-1000/ });

    await act(async () => {
      window.dispatchEvent(
        Object.assign(new Event('unhandledrejection', { cancelable: true }), {
          reason: new ApiError(500, 'boom'),
        })
      );
    });

    expect(screen.getByRole('alert').textContent).toBe('Something went wrong.');
  });
});

describe('empty states', () => {
  const empty = (path: string) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) =>
        String(input).includes('agent/me/')
          ? new Response(JSON.stringify(me))
          : new Response(
              JSON.stringify({
                conversations: [],
                contacts: [],
                companies: [],
                replies: [],
                deals: [],
              })
            )
      )
    );
    window.history.replaceState(null, '', path);
    return render(<HelpdeskAdmin basePath="/support" locale="en" />);
  };

  it('says how the first conversation arrives on an empty inbox', async () => {
    empty('/support/conversations/');
    expect(await screen.findByText('No conversations yet.')).toBeTruthy();
    expect(
      screen.getByText(
        'The first message from the widget or by email shows up here.'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('names a filter that hides every conversation and clears it', async () => {
    empty('/support/conversations/?status=resolved&q=export');
    expect(
      await screen.findByText('Nothing matches these filters.')
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(window.location.pathname + window.location.search).toBe(
      '/support/conversations/'
    );
    expect(await screen.findByText('No conversations yet.')).toBeTruthy();
    expect(
      (screen.getByRole('searchbox', { name: 'Search' }) as HTMLInputElement)
        .value
    ).toBe('');
  });

  it.each([
    ['/support/contacts/', 'No contacts yet.'],
    ['/support/contacts/?q=nobody', 'Nothing matches these filters.'],
    ['/support/companies/', 'No companies yet.'],
    ['/support/companies/?q=nobody', 'Nothing matches these filters.'],
    ['/support/canned/', 'No canned replies yet.'],
  ])('tells %s what fills it', async (path, title) => {
    empty(path);
    expect(await screen.findByText(title)).toBeTruthy();
  });

  it('shows one empty state over an empty deals board, not one per column', async () => {
    empty('/support/deals/');
    expect(await screen.findByText('No deals yet.')).toBeTruthy();
    expect(screen.getAllByRole('region')).toHaveLength(me.dealStages.length);
    expect(screen.queryByText('Drag a deal here')).toBeNull();
  });
});

describe('bulk changes', () => {
  const three = ['c1', 'c2', 'c3'].map((id, i) => ({
    ...conversation,
    id,
    reference: `DG-100${i}`,
    subject: `Outage report ${i}`,
  }));
  const posts: unknown[] = [];
  let fail: { status: number; error: string; ids?: string[] } | null = null;
  let unsent: string[] = [];

  beforeEach(() => {
    posts.length = 0;
    fail = null;
    routes['agent/conversations/?'] = { conversations: three };
    routes['agent/agents/'] = {
      agents: [{ id: 'a2', name: 'Grace Hopper', email: null }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('agent/conversations/bulk')) {
          posts.push(JSON.parse(String(init?.body)));
          return fail
            ? new Response(JSON.stringify(fail), { status: fail.status })
            : new Response(
                JSON.stringify(
                  unsent.length > 0
                    ? { ok: false, failed: unsent }
                    : { ok: true }
                )
              );
        }
        return respond(url);
      })
    );
    onTestFinished(() => {
      unsent = [];
      routes['agent/conversations/?'] = { conversations: [conversation] };
      routes['agent/agents/'] = { agents: [] };
    });
  });

  // The selection count; a toast is a second status.
  const status = () =>
    document.querySelector('.sa-sr-only[role="status"]') as HTMLElement;

  it('selects a range with shift-click and resolves it in one request', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Select DG-1000' })
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select DG-1002' }), {
      shiftKey: true,
    });
    const bar = screen.getByRole('toolbar', { name: 'Change selected' });

    fireEvent.change(within(bar).getByRole('combobox', { name: 'Status' }), {
      target: { value: 'resolved' },
    });

    await waitFor(() =>
      expect(posts).toEqual([{ ids: ['c1', 'c2', 'c3'], status: 'resolved' }])
    );
    expect(
      (await screen.findByText('Selected conversations changed.')).getAttribute(
        'role'
      )
    ).toBe('status');
    expect(status().textContent).toBe('3 selected');
    expect(window.location.pathname).toBe('/support/conversations/');
  });

  it('assigns, sets the priority and adds a tag to the selection', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Select DG-1001' })
    );
    const bar = screen.getByRole('toolbar', { name: 'Change selected' });
    await within(bar).findByRole('option', { name: 'Assignee: Grace Hopper' });

    fireEvent.change(within(bar).getByRole('combobox', { name: 'Assignee' }), {
      target: { value: 'a2' },
    });
    fireEvent.change(within(bar).getByRole('combobox', { name: 'Priority' }), {
      target: { value: 'urgent' },
    });
    fireEvent.change(within(bar).getByRole('combobox', { name: 'Add tag' }), {
      target: { value: ' Outage ' },
    });
    fireEvent.submit(within(bar).getByRole('combobox', { name: 'Add tag' }));
    fireEvent.change(within(bar).getByRole('combobox', { name: 'Assignee' }), {
      target: { value: 'none' },
    });

    await waitFor(() =>
      expect(posts).toEqual([
        { ids: ['c2'], assigneeId: 'a2' },
        { ids: ['c2'], priority: 'urgent' },
        { ids: ['c2'], addTag: 'outage' },
        { ids: ['c2'], assigneeId: null },
      ])
    );
  });

  it('selects all, keeps the selection across a refresh that drops a row, and clears it', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('checkbox', { name: 'Select DG-1001' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(status().textContent).toBe('3 selected');

    routes['agent/conversations/?'] = { conversations: [three[2], three[0]] };
    act(() => {
      window.dispatchEvent(new Event('helpdesk:changed'));
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('checkbox', { name: 'Select DG-1001' })
      ).toBeNull()
    );
    expect(status().textContent).toBe('2 selected');
    const all = screen.getByRole('checkbox', {
      name: 'Select all',
    }) as HTMLInputElement;
    expect([all.checked, all.indeterminate]).toEqual([true, false]);

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(status().textContent).toBe('');
    expect(
      screen.queryByRole('toolbar', { name: 'Change selected' })
    ).toBeNull();
  });

  it('toggles the highlighted row with x and marks select-all as partial', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('checkbox', { name: 'Select DG-1000' });

    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'x' });

    const second = screen.getByRole('checkbox', {
      name: 'Select DG-1001',
    }) as HTMLInputElement;
    const all = screen.getByRole('checkbox', {
      name: 'Select all',
    }) as HTMLInputElement;
    expect([second.checked, all.checked, all.indeterminate]).toEqual([
      true,
      false,
      true,
    ]);
    expect(status().textContent).toBe('1 selected');
  });

  it('names the conversation a change failed on and keeps the selection', async () => {
    fail = { status: 404, error: 'Not found', ids: ['c3'] };
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Select DG-1000' })
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select DG-1002' }));
    const bar = screen.getByRole('toolbar', { name: 'Change selected' });

    fireEvent.change(within(bar).getByRole('combobox', { name: 'Status' }), {
      target: { value: 'resolved' },
    });

    expect((await screen.findByRole('alert')).textContent).toBe(
      'None of the selected conversations were changed. It failed on DG-1002.'
    );
    expect(status().textContent).toBe('2 selected');
  });

  it('offers a failed text again, a note never as a reply', async () => {
    stubDialogs();
    fail = { status: 500, error: 'Down' };
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Select DG-1000' })
    );
    const write = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name }));
      return within(screen.getByRole('dialog')).getByRole('textbox');
    };
    const editor = write('Note on all');
    editor.innerHTML = 'They owe us money';
    fireEvent.input(editor);
    fireEvent.submit(editor.closest('form') as HTMLFormElement);
    await screen.findByRole('alert');

    expect(write('Reply to all').textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(write('Note on all').textContent).toBe('They owe us money');
    expect(posts).toEqual([{ ids: ['c1'], note: 'They owe us money' }]);
  });

  it('leaves only those selected that a text did not reach', async () => {
    unsent = ['c3'];
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Select DG-1000' })
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select DG-1002' }));
    const bar = screen.getByRole('toolbar', { name: 'Change selected' });
    fireEvent.change(within(bar).getByRole('combobox', { name: 'Status' }), {
      target: { value: 'resolved' },
    });

    expect((await screen.findByRole('alert')).textContent).toContain(
      'could not be sent to DG-1002.'
    );
    await waitFor(() => expect(status().textContent).toBe('1 selected'));
    expect(
      (
        screen.getByRole('checkbox', {
          name: 'Select DG-1002',
        }) as HTMLInputElement
      ).checked
    ).toBe(true);
  });

  it("shows the server's reason for a refusal that names no conversation", async () => {
    fail = { status: 400, error: 'Unknown agent' };
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Select DG-1000' })
    );
    const bar = screen.getByRole('toolbar', { name: 'Change selected' });

    fireEvent.change(within(bar).getByRole('combobox', { name: 'Status' }), {
      target: { value: 'resolved' },
    });

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Unknown agent'
    );
  });

  it('refuses a selection over the bulk limit without sending it', async () => {
    routes['agent/conversations/?'] = {
      conversations: Array.from({ length: 101 }, (_, i) => ({
        ...conversation,
        id: `m${i}`,
        reference: `DG-${2000 + i}`,
      })),
    };
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('checkbox', { name: 'Select DG-2000' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    const bar = screen.getByRole('toolbar', { name: 'Change selected' });
    const select = within(bar).getByRole('combobox', {
      name: 'Status',
    }) as HTMLSelectElement;

    fireEvent.change(select, { target: { value: 'resolved' } });

    expect(screen.getByRole('alert').textContent).toBe(
      'Select at most 100 conversations.'
    );
    expect(select.disabled).toBe(true);
    expect(
      (
        within(bar).getByRole('combobox', {
          name: 'Add tag',
        }) as HTMLInputElement
      ).disabled
    ).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(posts).toEqual([]);
  });

  it('leaves the selection alone when x comes with Ctrl, Cmd or Alt', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('checkbox', { name: 'Select DG-1000' });

    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'x', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 'x', metaKey: true });
    fireEvent.keyDown(document.body, { key: 'x', altKey: true });

    expect(status().textContent).toBe('');
    fireEvent.keyDown(document.body, { key: 'x' });
    expect(status().textContent).toBe('1 selected');
  });

  it('selects a range from the keyboard with shift and x', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('checkbox', { name: 'Select DG-1000' });

    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'x' });
    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'j' });
    fireEvent.keyDown(document.body, { key: 'X', shiftKey: true });

    expect(status().textContent).toBe('3 selected');
  });
});

describe('conversation shortcuts', () => {
  const patches: Record<string, unknown>[] = [];
  beforeEach(() => {
    patches.length = 0;
    let current = conversation;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PATCH') {
          const values = JSON.parse(String(init.body));
          patches.push(values);
          current = { ...current, ...values };
        }
        if (url.includes('agent/conversations/c1/'))
          return new Response(
            JSON.stringify({
              ...(original as object),
              conversation: current,
            })
          );
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
  });
  const select = (name: string) =>
    screen.getByRole('combobox', { name }) as HTMLSelectElement;

  it('resolves with e and says so', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');

    fireEvent.keyDown(document.body, { key: 'e' });
    fireEvent.keyDown(document.body, { key: 'e' });

    expect(await screen.findByText('Resolved DG-1000')).toBeTruthy();
    await waitFor(() => expect(select('Status').value).toBe('resolved'));
    expect(patches).toEqual([{ status: 'resolved' }]);
  });

  it('assigns to me with a and says so', async () => {
    routes['agent/agents/'] = {
      agents: [{ id: 'a1', name: 'Agent', email: null }],
    };
    onTestFinished(() => {
      routes['agent/agents/'] = { agents: [] };
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');

    fireEvent.keyDown(document.body, { key: 'a' });

    expect(await screen.findByText('Assigned to you')).toBeTruthy();
    await waitFor(() => expect(select('Assignee').value).toBe('a1'));
    expect(patches).toEqual([{ assigneeId: 'a1' }]);
  });

  it('sends both a and e pressed one after the other', async () => {
    routes['agent/agents/'] = {
      agents: [{ id: 'a1', name: 'Agent', email: null }],
    };
    onTestFinished(() => {
      routes['agent/agents/'] = { agents: [] };
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');

    fireEvent.keyDown(document.body, { key: 'a' });
    fireEvent.keyDown(document.body, { key: 'e' });

    await waitFor(() => expect(select('Status').value).toBe('resolved'));
    await waitFor(() => expect(select('Assignee').value).toBe('a1'));
    expect(patches).toEqual([{ assigneeId: 'a1' }, { status: 'resolved' }]);
  });

  it('announces the toast in a status region that is there before it', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');
    const region = document.querySelector('.sa-toast');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region?.textContent).toBe('');

    fireEvent.keyDown(document.body, { key: 'e' });

    await waitFor(() => expect(region?.textContent).toBe('Resolved DG-1000'));
    expect(document.querySelector('.sa-toast')).toBe(region);
  });

  it('says so when resolving with e fails', async () => {
    const fetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) =>
        init?.method === 'PATCH'
          ? new Response(JSON.stringify({ error: 'boom' }), { status: 500 })
          : fetch(input, init)
      )
    );
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');

    fireEvent.keyDown(document.body, { key: 'e' });

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Something went wrong.'
    );
    expect(select('Status').value).toBe('open');
  });

  it('switches to the note with n and back to the reply with r, without typing the letter', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');

    expect(fireEvent.keyDown(document.body, { key: 'n' })).toBe(false);
    const note = await screen.findByRole('textbox', { name: 'Internal note' });
    await waitFor(() => expect(document.activeElement).toBe(note));
    expect(note.textContent).toBe('');

    fireEvent.keyDown(document.body, { key: 'r' });
    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    await waitFor(() => expect(document.activeElement).toBe(reply));
  });

  it('leaves the keys to the text while an agent types', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const reply = await screen.findByRole('textbox', { name: 'Reply' });

    for (const key of ['e', 'a', 'n', 'z', '?'])
      expect(fireEvent.keyDown(reply, { key })).toBe(true);
    fireEvent.keyDown(document.body, { key: 'e', metaKey: true });
    fireEvent.keyDown(document.body, { key: 'e', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 'e', altKey: true });

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(patches).toEqual([]);
    expect(select('Status').value).toBe('open');
    expect(screen.getByRole('textbox', { name: 'Reply' })).toBe(reply);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists every key in a sheet that ? opens, and takes no key while it is open', async () => {
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    onTestFinished(() => {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');

    fireEvent.keyDown(document.body, { key: '?', shiftKey: true });

    const sheet = await screen.findByRole('dialog', {
      name: 'Keyboard shortcuts',
    });
    // The theme's tokens are set on .sa, so a dialog outside it has no colours.
    expect(sheet.closest('.sa')).not.toBeNull();
    const keys = [...sheet.querySelectorAll('dt')].map(dt => dt.textContent);
    expect(keys).toEqual([
      'j k',
      '↵',
      'x',
      '⇧ x',
      'e',
      'a',
      'r',
      'n',
      's',
      'z',
      'Ctrl ↵',
      'Ctrl ⇧ ↵',
      'Ctrl B',
      'Ctrl I',
      'Ctrl U',
      'Ctrl K',
      '/',
      '?',
    ]);

    const closeButton = within(sheet).getByRole('button', { name: 'Close' });
    fireEvent.keyDown(closeButton, { key: 'e' });
    fireEvent.keyDown(document.body, { key: 'e' });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(patches).toEqual([]);

    fireEvent.click(closeButton);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('takes no single key once the agent turns them off, and remembers it', async () => {
    vi.stubGlobal('localStorage', sessionStorage);
    onTestFinished(() => sessionStorage.removeItem('helpdesk.keys'));
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    onTestFinished(() => {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');
    const reply = screen.getByRole('button', { name: 'Reply' });
    expect(reply.getAttribute('aria-keyshortcuts')).toBe('R');

    fireEvent.keyDown(document.body, { key: '?', shiftKey: true });
    const sheet = await screen.findByRole('dialog', {
      name: 'Keyboard shortcuts',
    });
    const box = within(sheet).getByRole('checkbox', {
      name: 'Single-key shortcuts',
    });
    expect((box as HTMLInputElement).checked).toBe(true);
    fireEvent.click(box);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(fireEvent.keyDown(document.body, { key: 'e' })).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(patches).toEqual([]);
    expect(reply.hasAttribute('aria-keyshortcuts')).toBe(false);

    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByText('The CSV export fails');
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true });
    fireEvent.keyDown(document.body, { key: 'e' });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(patches).toEqual([]);

    cleanup();
    window.history.replaceState(null, '', '/support/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await openTray();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Keyboard shortcuts' })
    );
    expect(
      await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    ).toBeTruthy();
  });
});

describe('inbox beside a conversation', () => {
  it('marks the open row, keeps the filters on the way back, and Escape returns to the row', async () => {
    window.history.replaceState(
      null,
      '',
      '/support/conversations/c1/?tag=billing'
    );
    // jsdom lays nothing out, so the wide container rule that shows the list never
    // matches, and a row that is not rendered cannot take focus.
    const wide = document.createElement('style');
    wide.textContent =
      '.sa-panes[data-open] > .sa-list-pane { display: block !important; }';
    document.head.append(wide);
    onTestFinished(() => wide.remove());
    const { container } = render(
      <HelpdeskAdmin basePath="/support" locale="en" />
    );
    await screen.findByText('The CSV export fails');
    const row = await screen.findByRole('link', { name: /DG-1000/ });
    expect(row.closest('li')?.getAttribute('aria-current')).toBe('true');
    expect(
      screen.getByRole('link', { name: 'Inbox' }).getAttribute('href')
    ).toBe('/support/conversations/?tag=billing');

    const composer = container.querySelector(
      '.sa-thread-pane [contenteditable="true"]'
    ) as HTMLElement;
    fireEvent.keyDown(composer, { key: 'Escape' });
    expect(document.activeElement).toBe(row);
  });
});

describe('details sidebar', () => {
  beforeEach(() => {
    // Newer Node versions shadow jsdom's localStorage with their own, which
    // is undefined unless Node runs with --localstorage-file.
    vi.stubGlobal('localStorage', sessionStorage);
    setAsideOn(true);
    window.history.replaceState(null, '', '/support/conversations/c1/');
  });
  const toggle = () =>
    screen.findByRole('button', { name: /^(Details|Hide details)$/ });
  const aside = () => screen.getByRole('complementary', { hidden: true });

  it('starts open and stays hidden once hidden', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const button = await toggle();
    expect(button.getAttribute('aria-label')).toBe('Hide details');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(aside().id);
    expect(aside().hidden).toBe(false);

    fireEvent.click(button);
    expect(button.getAttribute('aria-label')).toBe('Details');
    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    expect((await toggle()).getAttribute('aria-expanded')).toBe('false');
    expect(aside().hidden).toBe(true);
  });

  it('covers the thread with the details where both do not fit, and starts on the thread every time', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390);
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const button = await toggle();
    expect(aside().hidden).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Reply' })).toBeTruthy();

    fireEvent.click(button);
    expect(aside().hidden).toBe(false);
    expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();

    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await toggle();
    expect(aside().hidden).toBe(true);
  });

  it('keeps a group of details closed in the next conversation', async () => {
    onTestFinished(() => sessionStorage.removeItem('helpdesk.section.company'));
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await toggle();
    const group = () =>
      within(aside())
        .getByRole('heading', { name: 'Company' })
        .closest('details') as HTMLDetailsElement;
    expect(group().open).toBe(true);
    group().open = false;
    fireEvent(group(), new Event('toggle'));

    cleanup();
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await toggle();
    expect(group().open).toBe(false);
  });

  it('moves focus to the toggle when it hides the sidebar with focus inside', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const button = await toggle();
    const [inside] = within(aside()).getAllByRole('button');
    inside?.focus();
    expect(document.activeElement).toBe(inside);

    fireEvent.click(button);
    expect(aside().hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it('falls back to the default and still toggles when storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const button = await toggle();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(aside().hidden).toBe(true);
  });

  it('merges into an AI duplicate once both customers were named, and says why when it is refused', async () => {
    routes['agent/conversations/c1/'] = {
      ...(original as object),
      conversation: {
        ...conversation,
        mergedIntoId: null,
        aiSuggestion: {
          duplicates: [
            { conversationId: 'c2', reference: 'DG-1001', reason: 'Same' },
          ],
        },
      },
    };
    routes['agent/conversations/?q=DG-1001'] = {
      conversations: [
        {
          ...conversation,
          id: 'c2',
          reference: 'DG-1001',
          subject: 'CSV export',
          contact: { id: 'p2', name: 'Bob', email: 'bob@example.test' },
        },
      ],
    };
    routes['agent/conversations/c2/'] = {
      contact: {
        id: 'p2',
        name: 'Bob',
        email: 'bob@example.test',
        unconfirmed: true,
      },
    };
    let refused = true;
    let lookup = Promise.resolve();
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
      delete routes['agent/conversations/?q=DG-1001'];
      delete routes['agent/conversations/c2/'];
    });
    const posts: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST') {
          posts.push({ url, body: JSON.parse(String(init.body)) });
          return new Response(
            JSON.stringify(
              refused ? { error: 'Changed', code: 'changed' } : { ok: true }
            ),
            { status: refused ? 409 : 200 }
          );
        }
        if (url.includes('agent/conversations/c2/')) await lookup;
        return respond(url);
      })
    );
    const { showModal, close } = HTMLDialogElement.prototype;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    };
    onTestFinished(() => {
      Object.assign(HTMLDialogElement.prototype, { showModal, close });
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    const open = async () => {
      const menu = openMenu(
        await screen.findByRole('button', { name: 'More options' })
      );
      fireEvent.click(
        within(menu).getByRole('button', { name: 'Merge into…' })
      );
    };
    await open();
    // Closed while the other customer was still looked up: nothing is asked.
    let found = () => {};
    lookup = new Promise(resolve => {
      found = resolve;
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'DG-1001 CSV export' })
    );
    const dialog = screen.getByRole('dialog', { name: 'Merge into…' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await open();
    await act(async () => {
      found();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(screen.queryByRole('dialog', { name: 'Merge' })).toBeNull();
    const answer = async (name: string) => {
      fireEvent.click(
        await screen.findByRole('button', { name: 'DG-1001 CSV export' })
      );
      const ask = await screen.findByRole('dialog', { name: 'Merge' });
      expect(ask.textContent).toContain(
        'DG-1000 belongs to Ada (ada@example.test), DG-1001 to Bob (bob@example.test · Unverified).'
      );
      fireEvent.click(within(ask).getByRole('button', { name }));
    };
    await answer('Cancel');
    expect(posts).toHaveLength(0);
    // Its question gone, the dialog itself is still there.
    await answer('Merge');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'A customer’s address changed since you opened this conversation.'
    );
    refused = false;
    await answer('Merge');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.url).toContain('agent/conversations/c1/merge');
    expect(posts[1]?.body).toEqual({
      targetId: 'c2',
      seen: { source: 'ada@example.test', target: 'bob@example.test' },
    });
  });

  it.each(['the button', 'the search'])(
    'marks whom a merge locked out, and lets them in from %s after a question',
    async from => {
      const show = (locked: boolean) => {
        routes['agent/conversations/c1/'] = {
          ...(original as object),
          participants: [
            {
              id: 'p2',
              name: 'Bob',
              email: 'bob@example.test',
              unconfirmed: true,
              locked,
            },
          ],
        };
      };
      show(true);
      onTestFinished(() => {
        routes['agent/conversations/c1/'] = original;
      });
      const posts: { url: string; body: unknown }[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string, init?: RequestInit) => {
          const url = String(input);
          if (init?.method === 'POST' && url.includes('/participants')) {
            posts.push({ url, body: JSON.parse(String(init.body)) });
            show(false);
            return new Response('{"ok":true}');
          }
          if (url.includes('agent/contacts/?q=')) {
            return new Response(
              JSON.stringify({
                contacts: [
                  { id: 'p2', name: 'Bob', email: 'bob@example.test' },
                ],
              })
            );
          }
          return respond(url);
        })
      );
      const { showModal, close } = HTMLDialogElement.prototype;
      HTMLDialogElement.prototype.showModal = function () {
        this.open = true;
      };
      HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new Event('close'));
      };
      onTestFinished(() => {
        Object.assign(HTMLDialogElement.prototype, { showModal, close });
      });
      window.history.replaceState(null, '', '/support/conversations/c1/');
      render(<HelpdeskAdmin basePath="/support" locale="en" />);

      expect(
        await screen.findByText('bob@example.test · Unverified · No access yet')
      ).toBeTruthy();
      if (from === 'the button') {
        fireEvent.click(
          screen.getByRole('button', { name: 'Give access to Bob' })
        );
      } else {
        fireEvent.change(
          screen.getByRole('searchbox', { name: 'Add contact' }),
          { target: { value: 'bob' } }
        );
        fireEvent.click(
          await screen.findByRole('button', { name: /bob@example\.test/ })
        );
      }
      const ask = await screen.findByRole('dialog', { name: 'Give access' });
      expect(ask.textContent).toContain(
        'Nobody has confirmed that this address belongs to Bob (bob@example.test).'
      );
      expect(posts).toHaveLength(0);
      fireEvent.click(within(ask).getByRole('button', { name: 'Give access' }));
      expect(
        await screen.findByText('Bob can now read this conversation')
      ).toBeTruthy();
      expect(posts.map(p => p.body)).toEqual([{ contactId: 'p2' }]);
      expect(screen.queryByText(/No access yet/)).toBeNull();
    }
  );

  it('links a merged conversation to its target and offers no second merge', async () => {
    routes['agent/conversations/c1/'] = {
      ...(original as object),
      conversation: {
        ...conversation,
        status: 'resolved',
        mergedIntoId: 'c2',
      },
      events: [
        {
          id: 'e1',
          kind: 'merged.into',
          data: { conversationId: 'c2', reference: 'DG-1001' },
          agentId: 'a1',
          agentName: 'Grace',
          createdAt: new Date().toISOString(),
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    const banner = await screen.findByRole('link', {
      name: 'Merged into DG-1001.',
    });
    expect(banner.getAttribute('href')).toBe('/support/conversations/c2/');
    expect(screen.getByText('Grace merged this into DG-1001')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Merge into…' })).toBeNull();
  });

  it('shows the overview numbers and a table by inbox and assignee for the chosen period', async () => {
    window.history.replaceState(null, '', '/support/overview/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const totals = await waitFor(() => {
      const list = document.querySelector('.sa-stats');
      if (!list) throw new Error('no stats');
      return list as HTMLElement;
    });
    expect([...totals.querySelectorAll('div')].map(d => d.textContent)).toEqual(
      [
        'New4',
        'Resolved2',
        'Reopened0',
        'Median first response2 hr',
        '90th percentile first response—',
        'Median resolution2 days',
        '90th percentile resolution—',
        'Rated good3',
        'Rated bad1',
      ]
    );
    // Each figure that is a list opens the inbox on its filter; the medians are not lists.
    const link = (name: string) =>
      screen.getByRole('link', { name }).getAttribute('href');
    expect(screen.queryByRole('link', { name: '4' })).toBeNull();
    expect(link('2')).toBe('/support/conversations/?status=resolved&days=30');
    expect(link('3')).toBe('/support/conversations/?status=rated-good&days=30');
    expect(link('1')).toBe('/support/conversations/?status=rated-bad&days=30');
    expect(link('Sales')).toBe(
      '/support/conversations/?inbox=sales&status=any&days=30'
    );
    expect(link('Unassigned')).toBe(
      '/support/conversations/?assignee=none&status=any&days=30'
    );
    expect(link('billing · 3')).toBe(
      '/support/conversations/?tag=billing&status=any&days=30'
    );
    const [byInbox, byAgent] = screen.getAllByRole('table');
    expect(
      within(byInbox as HTMLElement).getByRole('row', { name: /Sales/ })
        .textContent
    ).toBe('Sales422 hr—2 days—');
    expect(
      within(byAgent as HTMLElement).getByRole('row', { name: /Unassigned/ })
        .textContent
    ).toBe('Unassigned4230 min———');
    expect(screen.getByText('billing · 3')).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Period' }), {
      target: { value: '7' },
    });
    expect(
      await screen.findByText(
        'No conversations were opened or resolved in this period.'
      )
    ).toBeTruthy();
  });
});

describe('features and the send menu', () => {
  it('leaves out the Deals tab, the deals on a contact and the board when deals are off', async () => {
    routes['agent/me/'] = { ...me, features: { ...me.features, deals: false } };
    onTestFinished(() => {
      routes['agent/me/'] = me;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (!url.endsWith('agent/contacts/p1/')) return respond(url);
        return new Response(
          JSON.stringify({
            contact: {
              id: 'p1',
              name: 'Ada',
              email: 'ada@example.test',
              companyId: null,
              leadStage: null,
              tags: [],
              custom: {},
              blocked: false,
              createdAt: new Date().toISOString(),
            },
            identities: [],
            company: null,
            conversations: [],
            timeline: [],
            deals: [{ id: 'd1', title: 'Renewal', stage: 'new' }],
          })
        );
      })
    );
    window.history.replaceState(null, '', '/support/contacts/p1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const nav = await screen.findByRole('navigation', { name: 'Sections' });
    const tabs = within(nav)
      .getAllByRole('button')
      .map(b => b.textContent);
    expect(tabs).not.toContain('Deals');
    expect(tabs).toContain('Statistics');
    expect(
      await screen.findByRole('heading', { name: 'Identities' })
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Deals' })).toBeNull();

    cleanup();
    window.history.replaceState(null, '', '/support/deals/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    expect(await screen.findByRole('link', { name: /DG-1000/ })).toBeTruthy();
  });

  it('resolves without a reply from the menu beside Send, which stays live while Send is not', async () => {
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patches.push(JSON.parse(String(init.body)));
          return new Response('{}');
        }
        return respond(String(input));
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const options = await screen.findByRole('button', {
      name: 'Send options',
    });
    const send = screen.getByRole('button', { name: 'Send' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect((options as HTMLButtonElement).disabled).toBe(false);

    openMenu(options);
    const sendResolve = screen.getByRole('button', {
      name: 'Send and resolve',
    });
    expect((sendResolve as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(
      screen.getByRole('button', { name: 'Resolve without a reply' })
    );

    await waitFor(() => expect(patches).toEqual([{ status: 'resolved' }]));
    expect(await screen.findByText('Resolved DG-1000')).toBeTruthy();
  });

  it('filters by status and rating above the list, without opening the tray', async () => {
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const status = await screen.findByRole('combobox', { name: 'Status' });
    expect(
      within(status)
        .getAllByRole('option')
        .map(o => o.textContent)
        .slice(-3)
    ).toEqual(['Snoozed', 'Rated good', 'Rated bad']);

    fireEvent.change(status, { target: { value: 'rated-good' } });
    expect(window.location.search).toBe('?status=rated-good');
  });

  it('assigns, resolves and reopens a conversation from its header', async () => {
    const patches: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (init?.method === 'PATCH') {
          patches.push(JSON.parse(String(init.body)));
          return new Response('{}');
        }
        return respond(String(input));
      })
    );
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = original;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Assign to me' })
    );
    await waitFor(() => expect(patches).toEqual([{ assigneeId: 'a1' }]));

    routes['agent/conversations/c1/'] = {
      ...(original as object),
      conversation: { ...conversation, assigneeId: 'a1', status: 'resolved' },
    };
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    const reopen = await screen.findByRole('button', { name: 'Reopen' });
    expect(screen.queryByRole('button', { name: 'Assign to me' })).toBeNull();
    expect(patches.at(-1)).toEqual({ status: 'resolved' });

    fireEvent.click(reopen);
    await waitFor(() => expect(patches.at(-1)).toEqual({ status: 'open' }));
  });
});

describe('filters beside an open conversation', () => {
  it('takes Escape in the Send menu and gives focus back to its button, not to the inbox list', async () => {
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const options = await screen.findByRole('button', {
      name: 'Send options',
    });
    openMenu(options);
    fireEvent.keyDown(
      screen.getByRole('button', { name: 'Resolve without a reply' }),
      { key: 'Escape' }
    );
    expect(document.activeElement).toBe(options);
  });

  it('keeps the conversation open when the sidebar changes the list', async () => {
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('textbox', { name: 'Reply' });

    fireEvent.click(
      within(await sidebar()).getByRole('button', { name: /^Assigned to me/ })
    );

    expect(window.location.pathname).toBe('/support/conversations/c1/');
    expect(window.location.search).toBe('?assignee=me');
    expect(screen.getByRole('textbox', { name: 'Reply' })).toBeTruthy();
  });

  it('leaves the window alone when a thread opens or changes, and scrolls to the top when leaving it', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const second = {
      ...conversation,
      id: 'c2',
      reference: 'DG-1001',
      subject: 'Second',
    };
    routes['agent/conversations/?'] = { conversations: [conversation, second] };
    routes['agent/conversations/c2/'] = {
      ...(original as object),
      conversation: second,
    };
    onTestFinished(() => {
      scrollTo.mockRestore();
      routes['agent/conversations/?'] = { conversations: [conversation] };
      delete routes['agent/conversations/c2/'];
    });
    window.history.replaceState(null, '', '/support/conversations/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    fireEvent.click(await screen.findByRole('link', { name: /DG-1000/ }));
    expect(window.location.pathname).toBe('/support/conversations/c1/');
    await screen.findByRole('textbox', { name: 'Reply' });
    fireEvent.click(
      await screen.findByRole('link', { name: /DG-1001/, hidden: true })
    );
    expect(window.location.pathname).toBe('/support/conversations/c2/');
    expect(scrollTo).not.toHaveBeenCalled();

    const pane = document.querySelector('.sa-thread-pane') as HTMLElement;
    fireEvent.click(
      await within(pane).findByRole('link', { name: 'Inbox', hidden: true })
    );
    expect(window.location.pathname).toBe('/support/conversations/');
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
});

describe('loading a conversation', () => {
  it('draws the loading thread without a details column when the agent keeps it closed, so the panes do not move once it loads', async () => {
    localStorage.setItem('helpdesk.aside', 'closed');
    onTestFinished(() => localStorage.removeItem('helpdesk.aside'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) =>
        String(input).endsWith('agent/conversations/c1/')
          ? new Promise<Response>(() => {})
          : respond(String(input))
      )
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    const { container } = render(
      <HelpdeskAdmin basePath="/support" locale="en" />
    );
    const skeleton = await waitFor(() => {
      const found = container.querySelector('.sa-thread-pane .sa-skeleton');
      if (!found) throw new Error('no skeleton');
      return found;
    });
    expect(skeleton.querySelector('aside')?.hidden).toBe(true);
  });
});

describe('typing', () => {
  it('tells the customer an agent is writing a reply, at most every few seconds, and never for a note', async () => {
    routes['agent/conversations/c1/typing/'] = { ok: true };
    onTestFinished(() => {
      delete routes['agent/conversations/c1/typing/'];
    });
    const pings: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/typing')) pings.push(init?.method ?? 'GET');
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    const type = (box: HTMLElement, text: string) => {
      box.innerHTML = text;
      fireEvent.input(box);
    };

    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    type(reply, 'Hello');
    type(reply, 'Hello there');
    fireEvent.click(screen.getByRole('button', { name: 'Internal note' }));
    type(screen.getByRole('textbox', { name: 'Internal note' }), 'Ask billing');

    await waitFor(() => expect(pings).toEqual(['POST']));
  });

  it('shows the customer typing in the open thread as soon as the stream says so', async () => {
    const encoder = new TextEncoder();
    let push: (text: string) => void = () => {};
    const detail = routes['agent/conversations/c1/'] as {
      conversation: object;
    };
    onTestFinished(() => {
      routes['agent/conversations/c1/'] = detail;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        if (url.includes('agent/events')) {
          return new Response(
            new ReadableStream({
              start(controller) {
                push = text => controller.enqueue(encoder.encode(text));
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } }
          );
        }
        if (url.includes('agent/me/'))
          return new Response(JSON.stringify({ ...me, realtime: true }));
        return respond(url);
      })
    );
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    await screen.findByRole('textbox', { name: 'Reply' });
    expect(screen.queryByText('The customer is typing…')).toBeNull();

    routes['agent/conversations/c1/'] = {
      ...detail,
      conversation: { ...detail.conversation, customerTyping: true },
    };
    await act(async () => {
      push(
        `event: change\ndata: ${JSON.stringify({ conversationId: 'c1', kind: 'typing', by: 'customer' })}\n\n`
      );
    });

    expect(await screen.findByText('The customer is typing…')).toBeTruthy();
  });

  it('looks again after every load that still shows the customer typing, so the line goes once they stop', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const detail = routes['agent/conversations/c1/'] as {
      conversation: object;
    };
    onTestFinished(() => {
      vi.useRealTimers();
      routes['agent/conversations/c1/'] = detail;
    });
    const typing = (on: boolean) => {
      routes['agent/conversations/c1/'] = {
        ...detail,
        conversation: { ...detail.conversation, customerTyping: on },
      };
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const url = String(input);
        // With a stream the thread polls only every 30 seconds.
        if (url.includes('agent/events'))
          return new Response(new ReadableStream(), {
            headers: { 'content-type': 'text/event-stream' },
          });
        if (url.includes('agent/me/'))
          return new Response(JSON.stringify({ ...me, realtime: true }));
        return respond(url);
      })
    );
    typing(true);
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
    expect(await screen.findByText('The customer is typing…')).toBeTruthy();

    await act(() => vi.advanceTimersByTimeAsync(7000));
    typing(false);
    await act(() => vi.advanceTimersByTimeAsync(7000));

    await waitFor(() =>
      expect(screen.queryByText('The customer is typing…')).toBeNull()
    );
  });
});

describe('a viewer', () => {
  it('reads the conversation and the inbox and is offered nothing to change', async () => {
    routes['agent/me/'] = { ...me, agent: { ...me.agent, role: 'viewer' } };
    onTestFinished(() => {
      routes['agent/me/'] = me;
    });
    window.history.replaceState(null, '', '/support/conversations/c1/');
    render(<HelpdeskAdmin basePath="/support" locale="en" />);

    expect(
      await screen.findByText(
        'You can read everything here and change nothing.'
      )
    ).toBeTruthy();
    await screen.findAllByText('Export broken');
    expect(screen.queryByRole('textbox', { name: 'Reply' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Merge into…' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'New conversation' })
    ).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Select/ })).toBeNull();
  });
});

describe('what an agent wrote or picked', () => {
  type Sent = { url: string; method: string; body: Record<string, unknown> };
  /** Records every write; `answer` may replace the response, or hold it back. */
  const intercept = (
    answer: (
      url: string,
      init?: RequestInit
    ) => Promise<Response | undefined> | undefined = () => undefined
  ) => {
    const sent: Sent[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const url = String(input);
        const { method = 'GET', body } = init ?? {};
        if (method !== 'GET' && !url.includes('/typing'))
          sent.push({ url, method, body: body && JSON.parse(String(body)) });
        const own = await answer(url, init);
        if (own) return own;
        return method === 'GET' ? respond(url) : new Response('{"id":"x"}');
      })
    );
    return sent;
  };
  /** An answer that waits until `release`. */
  const held = () => {
    let release = () => {};
    const wait = new Promise<void>(done => {
      release = done;
    });
    return { wait, release: () => act(async () => release()) };
  };
  const type = (box: HTMLElement, text: string) => {
    box.innerHTML = text;
    fireEvent.input(box);
  };
  const show = (path: string) => {
    window.history.replaceState(null, '', path);
    render(<HelpdeskAdmin basePath="/support" locale="en" />);
  };
  const button = (name: string) => screen.getByRole('button', { name });

  it('keeps what was typed while the reply before it was sending', async () => {
    const { wait, release } = held();
    intercept(async url => {
      if (url.includes('/messages')) await wait;
      return undefined;
    });
    show('/support/conversations/c1/');
    const reply = await screen.findByRole('textbox', { name: 'Reply' });
    type(reply, 'First');
    fireEvent.click(button('Send'));
    type(reply, 'First, and a second thought');
    await release();
    await screen.findByText('Sent');
    expect(reply.textContent).toBe('First, and a second thought');

    cleanup();
    show('/support/conversations/c1/');
    expect(
      (await screen.findByRole('textbox', { name: 'Reply' })).textContent
    ).toBe('First, and a second thought');
  });

  it('notifies a teammate named in a note that was finished after a reload', async () => {
    routes['agent/agents/'] = {
      agents: [{ id: 'a2', name: 'Bea', email: 'bea@example.test' }],
    };
    onTestFinished(() => {
      routes['agent/agents/'] = { agents: [] };
    });
    const sent = intercept();
    show('/support/conversations/c1/');
    await screen.findByRole('textbox', { name: 'Reply' });
    fireEvent.click(button('Internal note'));
    const note = () => screen.findByRole('textbox', { name: 'Internal note' });
    type(await note(), 'Ask @b');
    await screen.findByRole('listbox', { name: 'Mention a teammate' });
    fireEvent.keyDown(await note(), { key: 'Enter' });
    await waitFor(async () =>
      expect((await note()).textContent).toBe('Ask @Bea ')
    );

    cleanup();
    show('/support/conversations/c1/');
    type(await note(), 'Ask @Bea about it');
    fireEvent.click(button('Send'));
    await waitFor(() =>
      expect(sent.map(s => s.body)).toEqual([
        { body: 'Ask @Bea about it', internal: true, notify: ['a2'] },
      ])
    );
  });

  it('leaves the agent where they went while the queue’s reply was sending', async () => {
    const others = ['c2', 'c3'].map((id, i) => ({
      ...conversation,
      id,
      reference: `DG-100${i + 1}`,
      subject: `Conversation ${i + 1}`,
    }));
    routes['agent/conversations/?'] = {
      conversations: [conversation, ...others],
    };
    for (const c of others)
      routes[`agent/conversations/${c.id}/`] = {
        ...(original as object),
        conversation: c,
      };
    setQueueOn(true);
    onTestFinished(() => {
      routes['agent/conversations/?'] = { conversations: [conversation] };
      for (const c of others) delete routes[`agent/conversations/${c.id}/`];
      setQueueOn(false);
    });
    const { wait, release } = held();
    intercept(async url => {
      if (url.includes('/messages')) await wait;
      return undefined;
    });
    show('/support/conversations/');
    fireEvent.click(await screen.findByRole('link', { name: /DG-1000/ }));
    type(await screen.findByRole('textbox', { name: 'Reply' }), 'Fixed');
    fireEvent.click(button('Send'));
    fireEvent.click(screen.getByRole('link', { name: 'Inbox' }));
    fireEvent.click(await screen.findByRole('link', { name: /DG-1002/ }));
    await screen.findByRole('textbox', { name: 'Reply' });
    await release();
    await act(async () => {});
    expect(window.location.pathname).toBe('/support/conversations/c3/');
  });

  it('asks who the next new conversation is for', async () => {
    stubDialogs();
    const sent = intercept(async (url, init) =>
      init?.method === 'POST' && url.endsWith('agent/conversations/')
        ? new Response('{"conversation":{"id":"c1"}}', { status: 201 })
        : undefined
    );
    show('/support/conversations/');
    const open = async () => {
      fireEvent.click(
        await screen.findByRole('button', { name: 'New conversation' })
      );
      return within(
        await screen.findByRole('dialog', { name: 'New conversation' })
      );
    };
    let dialog = await open();
    const address = () =>
      dialog.getByLabelText('Email address') as HTMLInputElement;
    const name = () =>
      dialog.getByLabelText('Name (optional)') as HTMLInputElement;
    fireEvent.change(address(), { target: { value: 'jane@example.test' } });
    fireEvent.change(name(), { target: { value: 'Jane' } });
    fireEvent.change(dialog.getByLabelText('Subject'), {
      target: { value: 'Our call' },
    });
    type(dialog.getByRole('textbox', { name: 'Message' }), 'As promised');
    fireEvent.click(dialog.getByRole('button', { name: 'Start conversation' }));
    await waitFor(() =>
      expect(sent[0]?.body).toMatchObject({ email: 'jane@example.test' })
    );
    await waitFor(() =>
      expect(window.location.pathname).toBe('/support/conversations/c1/')
    );
    fireEvent.click(await screen.findByRole('link', { name: 'Inbox' }));
    dialog = await open();
    expect(address().value).toBe('');
    expect(name().value).toBe('');
  });

  it('shows the matches for what is in the search field, not for an older search that answered late', async () => {
    stubDialogs();
    const slow = held();
    intercept(async url => {
      if (!url.includes('agent/contacts/?q=')) return undefined;
      const first = url.includes('q=ad');
      if (first) await slow.wait;
      return new Response(
        JSON.stringify({
          contacts: [
            first ? { id: 'p1', name: 'Ada' } : { id: 'p2', name: 'Grace' },
          ],
        })
      );
    });
    show('/support/conversations/');
    fireEvent.click(
      await screen.findByRole('button', { name: 'New conversation' })
    );
    const search = screen.getByRole('searchbox', { name: 'Find a contact' });
    fireEvent.change(search, { target: { value: 'ad' } });
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(([url]) => String(url).includes('q=ad'))
      ).toBe(true)
    );
    fireEvent.change(search, { target: { value: 'grace' } });
    await screen.findByRole('button', { name: 'Grace' });
    await slow.release();
    expect(screen.getByRole('button', { name: 'Grace' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ada' })).toBeNull();
  });

  it('saves a second canned reply while the list still reloads after the first', async () => {
    stubDialogs();
    const { wait, release } = held();
    let saved = 0;
    const sent = intercept(async (url, init) => {
      if (!url.includes('agent/canned')) return undefined;
      if (init?.method === 'POST') {
        saved++;
        return new Response('{}');
      }
      if (saved > 0) await wait;
      return undefined;
    });
    show('/support/canned/');
    for (const title of ['One', 'Two']) {
      const [add] = await screen.findAllByRole('button', {
        name: /New canned reply/,
      });
      fireEvent.click(add as HTMLElement);
      const dialog = within(screen.getByRole('dialog'));
      const field = dialog.getByLabelText('Title') as HTMLInputElement;
      fireEvent.change(field, { target: { value: title } });
      const editor = dialog.getByRole('textbox', { name: 'Text' });
      editor.innerHTML = 'Hello';
      fireEvent.input(editor);
      fireEvent.submit(field.closest('form') as HTMLFormElement);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    await release();
    expect(sent.map(s => (s.body as { title: string }).title)).toEqual([
      'One',
      'Two',
    ]);
  });

  it('creates one deal on a double click, with a value in cents', async () => {
    stubDialogs();
    const { wait, release } = held();
    const sent = intercept(async (_, init) => {
      if (init?.method === 'POST') await wait;
      return undefined;
    });
    show('/support/deals/');
    fireEvent.click(await screen.findByRole('button', { name: 'New deal' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Title'), {
      target: { value: 'Pilot' },
    });
    const value = dialog.getByLabelText(/^Value/) as HTMLInputElement;
    fireEvent.change(value, { target: { value: '1250.50' } });
    expect(value.checkValidity()).toBe(true);
    const form = value.closest('form') as HTMLFormElement;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await release();
    await waitFor(() => expect(dialog.queryByText('Pilot')).toBeNull());
    expect(sent.map(s => s.body)).toEqual([
      expect.objectContaining({ title: 'Pilot', value: 1250.5 }),
    ]);
  });

  it.each([
    ['contacts', 'Ada', 'contacts/p1'],
    ['companies', 'Example Ltd', 'companies/o1'],
  ])('opens an entry of %s by its link', async (view, name, path) => {
    const entry = {
      id: path.split('/')[1],
      name,
      tags: [],
      custom: {},
      leadStage: null,
      createdAt: new Date().toISOString(),
    };
    intercept(async url =>
      new URL(url, 'https://host.test').pathname.endsWith(`agent/${view}/`)
        ? new Response(JSON.stringify({ [view]: [entry] }))
        : url.includes(`agent/${path}`)
          ? new Response(
              JSON.stringify({
                contact: entry,
                company: view === 'companies' ? entry : null,
                identities: [],
                links: [],
                context: {},
                contacts: [],
                conversations: [],
                timeline: [],
                deals: [],
              })
            )
          : undefined
    );
    show(`/support/${view}/`);
    const link = await screen.findByRole('link', { name });
    expect(link.getAttribute('href')).toBe(`/support/${path}/`);
    const before = window.history.length;
    fireEvent.click(link);
    expect(window.location.pathname).toBe(`/support/${path}/`);
    expect(window.history.length).toBe(before + 1);
    await screen.findByRole('heading', { name });
  });

  it('says before a contact is merged that this person will see all conversations', async () => {
    stubDialogs();
    const contact = {
      id: 'p1',
      name: 'Ada',
      email: 'ada@example.test',
      companyId: null,
      leadStage: null,
      tags: [],
      custom: {},
      createdAt: new Date().toISOString(),
    };
    intercept(async url =>
      url.includes('agent/contacts/?q=')
        ? new Response(
            JSON.stringify({ contacts: [{ id: 'p2', name: 'Ada K.' }] })
          )
        : url.endsWith('agent/contacts/p1/')
          ? new Response(
              JSON.stringify({
                contact,
                identities: [],
                company: null,
                links: [],
                conversations: [],
                timeline: [],
                deals: [],
              })
            )
          : undefined
    );
    show('/support/contacts/p1/');
    openMenu(await screen.findByRole('button', { name: 'More options' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Merge/ }));
    fireEvent.change(
      within(screen.getByRole('dialog')).getByRole('searchbox'),
      { target: { value: 'ada' } }
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Ada K.' }));
    expect(
      await screen.findByText(/this person will see all of them/)
    ).toBeTruthy();
  });

  it('loads the settings once for all their cards', async () => {
    routes['agent/me/'] = { ...me, ai: true };
    routes['agent/settings/'] = {
      confirmation: { en: 'Thanks!' },
      ai: allAi,
      closed: [{ date: '2099-12-25', name: 'Christmas' }],
      recipients: [],
    };
    onTestFinished(() => {
      routes['agent/me/'] = me;
      routes['agent/settings/'] = { confirmation: {} };
    });
    intercept();
    show('/support/settings/');
    expect(await screen.findByText(/Christmas/)).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'AI' })).toBeTruthy();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).includes('agent/settings'))
    ).toHaveLength(1);
  });

  it('offers a viewer to rename or delete a view of their own, not the team’s', async () => {
    stubDialogs();
    routes['agent/me/'] = { ...me, agent: { ...me.agent, role: 'viewer' } };
    routes['agent/views/'] = {
      views: [
        {
          id: 'v1',
          name: 'Team',
          query: 'status=open&priority=high',
          shared: true,
        },
        {
          id: 'v2',
          name: 'Own',
          query: 'status=open&priority=low',
          shared: false,
        },
      ],
    };
    onTestFinished(() => {
      routes['agent/me/'] = me;
      routes['agent/views/'] = { views: [] };
    });
    const tray = async () =>
      fireEvent.click(await screen.findByRole('button', { name: /^Filters/ }));
    show('/support/conversations/?priority=low');
    await tray();
    await screen.findByRole('button', { name: 'Delete view' });
    expect(button('Rename view')).toBeTruthy();
    cleanup();

    show('/support/conversations/?priority=high');
    await tray();
    // The filters are the team's view, or saving them would be offered.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Save as view' })).toBeNull()
    );
    expect(screen.queryByRole('button', { name: 'Delete view' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rename view' })).toBeNull();
    cleanup();

    show('/support/conversations/?priority=normal');
    await tray();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save as view' })
    );
    expect(screen.queryByLabelText('Share with the team')).toBeNull();
  });
});
