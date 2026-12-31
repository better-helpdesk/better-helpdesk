import { createHash, randomInt } from 'node:crypto';

import { DEFAULT_PRIORITIES } from '../config';
import { REFERENCE_LETTERS } from '../domain';
import {
  deliveryTime,
  type SlaClockFor,
  slaPatch,
  slaStart,
  waitsSince,
} from '../sla';
import {
  clock,
  type DatabaseAdapter,
  type Notification,
  type Where,
} from './adapter';
import {
  type AgentRole,
  type ConversationContext,
  helpdeskModel,
  type IdentityChannel,
  type Insert,
  type ModelName,
  type Row,
  type SlaNotice,
} from './model';

export type Contact = Row<'contact'> & { tags: string[] };
export type Company = Row<'company'> & { tags: string[] };
export type Conversation = Row<'conversation'> & { tags: string[] };
export type Agent = Row<'agent'>;
export type Message = Row<'message'>;
/** A reply the customer does not have yet. */
type Held = Message & { deliverAt: Date };
export type Attachment = Row<'attachment'>;
export type Deal = Row<'deal'>;
export type Activity = Row<'activity'>;
export type Job = Row<'job'>;
export type ConversationEvent = Row<'conversation_event'>;
export type AuditEntry = Row<'audit_log'>;
export type IdentityInput = {
  channel: IdentityChannel;
  externalId: string;
  verified: boolean;
};
type Tagged<M extends 'contact' | 'company' | 'conversation'> = Insert<M> & {
  tags?: string[];
};

export type InboxFilter = {
  inbox?: string;
  status?: string;
  assigneeId?: string | null;
  contactId?: string;
  companyId?: string;
  tag?: string;
  tier?: string;
  channel?: string;
  query?: string;
  /** `high` keeps the two highest priorities only. */
  priority?: 'high';
  /** Resolved, rated or, for any other status, opened, resolved or rated since then. */
  since?: Date;
  /** Longest waiting first by default; `priority` puts urgent and high on top, `sla` the nearest deadline. */
  sort?: 'waiting' | 'priority' | 'sla';
  limit?: number;
};

export type StoreOptions = {
  /** The SLA targets a conversation falls under; none when unset. */
  slaClock?: SlaClockFor;
  /** The least a customer waits for a reply, in milliseconds; none when unset. */
  minimumWait?: (conversation: Pick<Conversation, 'tier'>) => number;
  /** The host's priorities, lowest first; the defaults when unset. */
  priorities?: string[];
  /** What a conversation starts at when its caller names none. */
  defaultPriority?: string;
  /** The host's `referenceFormat`; new conversations go by their number when unset. */
  referenceFormat?: string;
};

const MAX_ATTEMPTS = 5;
/** When a job that failed for good would run: never. */
const NEVER = new Date('9999-12-31T00:00:00Z');
const MINUTE = 60_000;
/** How long the customer has to read a reply in the widget before it is mailed. */
export const NOTIFY_DELAY = 2 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);
/** Long `in` lists go in pieces; SQL Server takes about 2000 parameters per query. */
const CHUNK = 500;

const eq = (field: string, value: unknown): Where => ({ field, value });
const ne = (field: string, value: unknown): Where => ({
  field,
  op: 'ne',
  value,
});
const lt = (field: string, value: unknown): Where => ({
  field,
  op: 'lt',
  value,
});
const lte = (field: string, value: unknown): Where => ({
  field,
  op: 'lte',
  value,
});
const gt = (field: string, value: unknown): Where => ({
  field,
  op: 'gt',
  value,
});
const gte = (field: string, value: unknown): Where => ({
  field,
  op: 'gte',
  value,
});
/** Agent requests that change nothing worth a supervisor's look. */
export const UNAUDITED = new Set([
  'POST conversations/:id/typing',
  // The message a file is sent with is the change; staging it is not one.
  'POST conversations/:id/attachments',
  'POST notifications/seen',
]);
/** The route resource an audit entry names, and the table its id is in. */
const AUDIT_TARGETS = {
  conversations: 'conversation',
  contacts: 'contact',
  companies: 'company',
  deals: 'deal',
  canned: 'canned_reply',
  agents: 'agent',
} as const satisfies Record<string, ModelName>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const oneOf = (field: string, value: unknown[]): Where => ({
  field,
  op: 'in',
  value,
});
const contains = (field: string, value: string): Where => ({
  field,
  op: 'contains',
  value,
  insensitive: true,
});
const and = (...parts: (Where | false | undefined | null | '')[]): Where => ({
  and: parts.filter((p): p is Where => Boolean(p)),
});
const or = (...parts: (Where | false | undefined | null | '')[]): Where => ({
  or: parts.filter((p): p is Where => Boolean(p)),
});
const inSelect = (
  field: string,
  model: ModelName,
  selectField: string,
  where?: Where
): Where => ({
  field,
  op: 'in',
  select: { model, field: selectField, where },
});
const notInSelect = (
  field: string,
  model: ModelName,
  selectField: string,
  where?: Where
): Where => ({
  field,
  op: 'notIn',
  select: { model, field: selectField, where },
});
/**
 * The same instant as a time read back from the row. A database may keep
 * microseconds that a `Date` drops, so equality is a one-millisecond range.
 */
const at = (field: string, value: Date | null): Where =>
  value === null
    ? eq(field, null)
    : and(gte(field, value), lt(field, new Date(value.getTime() + 1)));

const notBlocked = notInSelect(
  'contactId',
  'contact',
  'id',
  eq('blocked', true)
);

/**
 * Someone else's conversation a code may still open: neither a signed-in
 * customer's nor shared with a company, which only the host's sign-in opens.
 */
const openToCode = and(
  eq('sharedWithCompany', false),
  notInSelect('contactId', 'identity', 'contactId', eq('channel', 'host'))
);

/** The rows that lock a conversation for a contact who proved `proven`, or nothing. */
const lockedFor = (contactId: string, proven: string | null) =>
  and(
    eq('contactId', contactId),
    eq('invitedAt', null),
    eq('removedAt', null),
    ne('email', null),
    proven && ne('email', proven)
  );

/**
 * The status agents go by: while a reply is held, the one that comes with it.
 * The row itself stays as the customer still sees it.
 */
const statusIs = (status: string) =>
  or(
    and(eq('heldUntil', null), eq('status', status)),
    and(ne('heldUntil', null), eq('heldStatus', status))
  );

/** The team still has something to answer: no reply is held, or the customer wrote after it. */
const notAnswered = or(eq('heldUntil', null), eq('heldStatus', 'open'));

const TAGS = {
  conversation: ['conversation_tag', 'conversationId'],
  contact: ['contact_tag', 'contactId'],
  company: ['company_tag', 'companyId'],
} as const;
type TaggedModel = keyof typeof TAGS;

function chunks<T>(items: T[]) {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) {
    out.push(items.slice(i, i + CHUNK));
  }
  return out;
}

/** For each model, the fields elsewhere that point at it, and what a delete does to them. */
const REFERENCES = new Map<
  ModelName,
  { model: ModelName; field: string; onDelete: 'cascade' | 'set null' }[]
>();
for (const [model, table] of Object.entries(helpdeskModel)) {
  for (const [field, spec] of Object.entries(
    table.fields as Record<
      string,
      { references?: { model: string; onDelete: 'cascade' | 'set null' } }
    >
  )) {
    if (!spec.references) continue;
    const target = spec.references.model as ModelName;
    REFERENCES.set(target, [
      ...(REFERENCES.get(target) ?? []),
      { model: model as ModelName, field, onDelete: spec.references.onDelete },
    ]);
  }
}

/** Keys built from an address can outgrow the column; their hash cannot. */
const rateKey = (name: string) =>
  name.length <= 200
    ? name
    : `sha256:${createHash('sha256').update(name).digest('hex')}`;

function latest<T extends Date | null>(a: T, b: Date | null): T {
  return (b && (!a || b > a) ? b : a) as T;
}

/** Someone on a conversation, as `listPeople` gives them. */
export type Person = {
  contact: Contact;
  /** The conversation is filed under them. */
  main: boolean;
  /** They were on it before, not only counted in for this look. */
  listed: boolean;
  /** Nobody proved their address: a visitor typed it, or the host does not vouch for it. */
  alone: boolean;
  /** They sign in through the host. */
  account: boolean;
  /** They sign in through the host or come from a browser of their own. */
  reachable: boolean;
  /** They proved the address they go by: by a code, by signed mail or by the host's word. */
  proven: boolean;
  invitedAt: Date | null;
  removedAt: Date | null;
  email: string | null;
  /** It opens to them only once they proved the address the row names. */
  locked: boolean;
};

/**
 * A merge joined the conversation with one that a visitor who only typed an
 * address could not read. The row then lets in who proves that address, and
 * outweighs that the conversation may be filed under them.
 */
export const isLocked = (
  row: Pick<Row<'participant'>, 'invitedAt' | 'removedAt' | 'email'>
) => row.email !== null && !row.invitedAt && !row.removedAt;

/** One address on a conversation is one person, however many contacts go by it. */
export const samePerson = (
  a: Pick<Person, 'contact' | 'alone'>,
  b: Pick<Person, 'contact' | 'alone'>
) =>
  a.contact.id === b.contact.id ||
  (!a.alone &&
    !b.alone &&
    a.contact.email !== null &&
    a.contact.email.toLowerCase() === b.contact.email?.toLowerCase());

/**
 * The addresses a removal holds for: the one the person went by then, and the
 * one they go by now. None when it holds for that contact alone.
 */
export const removedAddresses = (out: Person) =>
  out.removedAt && out.email !== null
    ? [out.email, out.contact.email?.toLowerCase()]
    : [];

/**
 * Whether the removal of `out` keeps `person` out as well; the same as the
 * store's `isKeptOut`. A visitor who only typed such an address shows nothing
 * of whose it is.
 */
export const keepsOut = (out: Person, person: Person) =>
  out.removedAt !== null &&
  (out.contact.id === person.contact.id ||
    ((!person.alone || person.account) &&
      person.contact.email !== null &&
      removedAddresses(out).includes(person.contact.email.toLowerCase())));

/**
 * How a contact comes in, by its own identities. An account is certain to be
 * the host's user, not to hold its address, and another address of theirs
 * proves nothing about the one they go by.
 */
function standingOf(contact: Pick<Contact, 'email'>, own: Row<'identity'>[]) {
  const account = own.some(i => i.channel === 'host');
  const reachable = account || own.some(i => i.channel === 'visitor');
  const proven = own.some(
    i =>
      i.verified &&
      (i.channel === 'visitor' ||
        (i.channel === 'email' &&
          i.externalId === contact.email?.toLowerCase()))
  );
  return { account, reachable, proven, alone: reachable && !proven };
}

export type HelpdeskStore = ReturnType<typeof createStore>;

/** Every query Better Helpdesk makes, written once over the adapter contract. */
export function createStore(
  adapter: DatabaseAdapter,
  options: StoreOptions = {}
) {
  const {
    slaClock = () => null,
    minimumWait = () => 0,
    priorities = DEFAULT_PRIORITIES,
    defaultPriority = 'normal',
    referenceFormat,
  } = options;
  const caps = adapter.capabilities;

  async function withTags<R extends { id: string }>(
    model: TaggedModel,
    rows: R[],
    db = adapter
  ): Promise<(R & { tags: string[] })[]> {
    if (rows.length === 0) return [];
    const [tagModel, owner] = TAGS[model];
    const byOwner = new Map<string, string[]>();
    for (const ids of chunks(rows.map(r => r.id))) {
      const tags = await db.findMany<Record<string, string>>(tagModel, {
        where: oneOf(owner, ids),
        orderBy: [{ field: 'position' }],
      });
      for (const t of tags) {
        const id = t[owner] as string;
        byOwner.set(id, [...(byOwner.get(id) ?? []), t.tag as string]);
      }
    }
    return rows.map(r => ({ ...r, tags: byOwner.get(r.id) ?? [] }));
  }

  async function oneWithTags<R extends { id: string }>(
    model: TaggedModel,
    row: R | null,
    db = adapter
  ) {
    if (!row) return null;
    const [tagged] = await withTags(model, [row], db);
    return tagged ?? null;
  }

  async function setTags(
    model: TaggedModel,
    id: string,
    tags: string[],
    db = adapter
  ) {
    const [tagModel, owner] = TAGS[model];
    await db.deleteMany(tagModel, eq(owner, id));
    for (const [position, tag] of [...new Set(tags)].entries()) {
      await db.create(tagModel, { [owner]: id, tag, position });
    }
  }

  async function get<M extends TaggedModel>(
    model: M,
    id: string,
    db = adapter
  ): Promise<(Row<M> & { tags: string[] }) | null> {
    const row = await db.findOne<Row<M> & { id: string }>(model, {
      where: eq('id', id),
    });
    return oneWithTags(model, row, db);
  }

  /** Writes a patch that may carry tags; true when the row matched. */
  async function patchTagged(
    model: TaggedModel,
    where: Where,
    id: string,
    patch: Record<string, unknown>,
    db = adapter
  ) {
    const { tags, ...rest } = patch;
    const columns = Object.values(rest).some(v => v !== undefined);
    if (!tags) {
      return columns
        ? (await db.updateMany(model, where, rest)) > 0
        : (await db.count(model, where)) > 0;
    }
    // The owner's row is locked so two tag writes take turns: the last one wins whole.
    return db.transaction(async tx => {
      const owner = await tx.findOne(model, { where, forUpdate: true });
      if (!owner) return false;
      if (columns) await tx.updateMany(model, eq('id', id), rest);
      await setTags(model, id, tags as string[], tx);
      return true;
    });
  }

  /** Writes `set` to the row `key` names, or creates it. Outside a transaction: a lost race retries. */
  async function upsert(
    model: ModelName,
    key: Where,
    set: Record<string, unknown>,
    create: Record<string, unknown>
  ) {
    if (Object.keys(set).length > 0) {
      if ((await adapter.updateMany(model, key, set)) > 0) return;
    } else if ((await adapter.count(model, key)) > 0) return;
    try {
      await adapter.create(model, create);
    } catch (error) {
      if ((await adapter.count(model, key)) === 0) throw error;
      if (Object.keys(set).length > 0) {
        await adapter.updateMany(model, key, set);
      }
    }
  }

  async function nextNumber(db: DatabaseAdapter) {
    const counter = await db.findOne<Row<'counter'>>('counter', {
      where: eq('name', 'reference'),
      forUpdate: true,
    });
    // The built-in migrations seed it; an adapter of your own may start without.
    if (!counter) {
      await db.create('counter', { name: 'reference', value: 1001 });
      return 1000;
    }
    await db.updateMany('counter', eq('name', 'reference'), {
      value: { increment: 1 },
    });
    return counter.value;
  }

  /** The conversation that goes by `code`: its own code, or its number when it has none. */
  function byReference(code: string) {
    return or(
      eq('code', code),
      // `number` is an int4; a longer digit run is no reference.
      /^[1-9]\d{0,9}$/.test(code) &&
        Number(code) <= 2_147_483_647 &&
        and(eq('number', Number(code)), eq('code', null))
    );
  }

  /** Runs in the transaction that creates the conversation: the counter's lock keeps two from taking one code. */
  async function nextReference(db: DatabaseAdapter) {
    const taken = async (code: string) =>
      (await db.count('conversation', byReference(code))) > 0;
    let number = await nextNumber(db);
    if (!referenceFormat) {
      // A format such as `####` may have given this number away as a code.
      while (await taken(String(number))) number = await nextNumber(db);
      return { number, code: null };
    }
    let format = referenceFormat;
    for (let draw = 1; ; draw++) {
      const code = format.replace(/[#X]/g, c =>
        c === '#'
          ? String(randomInt(10))
          : (REFERENCE_LETTERS[randomInt(REFERENCE_LETTERS.length)] as string)
      );
      if (!(await taken(code))) return { number, code };
      // A format running out gives longer codes rather than none.
      if (draw % 10 === 0) format += '#';
    }
  }

  async function namesOf(model: 'agent' | 'contact', ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    const names = new Map<
      string,
      { name: string | null; email: string | null }
    >();
    for (const part of chunks(wanted)) {
      for (const row of await adapter.findMany<{
        id: string;
        name: string | null;
        email: string | null;
      }>(model, {
        where: oneOf('id', part),
        select: ['id', 'name', 'email'],
      })) {
        names.set(row.id, row);
      }
    }
    return names;
  }

  function search(query: string): Where {
    if (caps.searchConversations) return caps.searchConversations(query);
    // ponytail: a LIKE scan per word; native full-text search when an inbox gets slow.
    return and(
      ...query
        .split(/\s+/)
        .filter(Boolean)
        .map(word =>
          or(
            contains('title', word),
            contains('subject', word),
            inSelect(
              'id',
              'message',
              'conversationId',
              and(contains('body', word), eq('automation', null))
            )
          )
        )
    );
  }

  /** The filters of the agent inbox, shared by its list and its counts. */
  function inboxWhere(filter: InboxFilter): Where {
    const q = filter.query?.trim();
    // A reference is what follows its prefix, whatever prefix that was. Longer
    // text is none, and each hyphen in it would add a condition.
    const references = (q && /^\S{1,100}$/.test(q) ? q.toUpperCase() : '')
      .split('-')
      .map((_, i, parts) => parts.slice(i).join('-'))
      .filter(Boolean);
    return and(
      filter.inbox && eq('inbox', filter.inbox),
      filter.status === 'snoozed'
        ? and(statusIs('pending'), ne('snoozedUntil', null))
        : filter.status === 'scheduled'
          ? ne('heldUntil', null)
          : filter.status === 'rated-good' || filter.status === 'rated-bad'
            ? eq('rating', filter.status.slice('rated-'.length))
            : filter.status && statusIs(filter.status),
      filter.assigneeId === null
        ? eq('assigneeId', null)
        : filter.assigneeId && eq('assigneeId', filter.assigneeId),
      filter.contactId && eq('contactId', filter.contactId),
      filter.companyId && eq('companyId', filter.companyId),
      filter.tag &&
        inSelect(
          'id',
          'conversation_tag',
          'conversationId',
          eq('tag', filter.tag)
        ),
      filter.tier && eq('tier', filter.tier),
      filter.channel && eq('channel', filter.channel),
      filter.priority === 'high' && oneOf('priority', priorities.slice(-2)),
      filter.since &&
        (filter.status === 'resolved'
          ? gte('resolvedAt', filter.since)
          : filter.status?.startsWith('rated-')
            ? gte('ratedAt', filter.since)
            : or(
                gte('createdAt', filter.since),
                gte('resolvedAt', filter.since),
                gte('ratedAt', filter.since)
              )),
      // A blocked sender's conversations stay on their contact page only.
      !filter.contactId && notBlocked,
      q && or(search(q), ...references.map(byReference))
    );
  }

  const inboxOrder = [
    { field: 'waitingSince', direction: 'asc', nulls: 'last' },
    { field: 'lastMessageAt', direction: 'desc' },
  ] as const;

  /**
   * Deletes rows and what hangs off them, children first, as the foreign
   * keys say. The store never leans on the database's cascades: SQL Server
   * refuses some of them and SQLite runs without them unless asked.
   */
  async function purge(model: ModelName, ids: string[], db: DatabaseAdapter) {
    for (const part of chunks(ids)) {
      for (const ref of REFERENCES.get(model) ?? []) {
        const pointing = oneOf(ref.field, part);
        if (ref.onDelete === 'set null') {
          await db.updateMany(ref.model, pointing, { [ref.field]: null });
        } else if ('id' in helpdeskModel[ref.model].fields) {
          const children = await db.findMany<{ id: string }>(ref.model, {
            where: pointing,
            select: ['id'],
          });
          await purge(
            ref.model,
            children.map(c => c.id),
            db
          );
        } else {
          await db.deleteMany(ref.model, pointing);
        }
      }
      await db.deleteMany(model, oneOf('id', part));
    }
  }

  async function idsOf(model: ModelName, where: Where, db = adapter) {
    const rows = await db.findMany<{ id: string }>(model, {
      where,
      select: ['id'],
    });
    return rows.map(r => r.id);
  }

  /**
   * Everyone on a conversation, its own contact first. `alone` is a visitor who
   * only typed an address, or an account the host never verified it for: nobody
   * else with that address is the same person. `also` counts one contact in who
   * may not be on it.
   */
  async function peopleOf(
    conversation: Pick<Conversation, 'id' | 'contactId'>,
    db = adapter,
    also?: string
  ): Promise<Person[]> {
    const rows = await db.findMany<Row<'participant'>>('participant', {
      where: eq('conversationId', conversation.id),
    });
    const ids = [
      ...new Set([
        conversation.contactId,
        ...rows.map(r => r.contactId),
        ...(also ? [also] : []),
      ]),
    ];
    // Before the contacts: an address confirmed in between then still counts as
    // typed, where the other way round the one they had before would be proven.
    const identities = await db.findMany<Row<'identity'>>('identity', {
      where: oneOf('contactId', ids),
    });
    const contacts = await withTags(
      'contact',
      await db.findMany<Row<'contact'>>('contact', { where: oneOf('id', ids) }),
      db
    );
    return ids.flatMap(id => {
      const contact = contacts.find(c => c.id === id);
      if (!contact) return [];
      const row = rows.find(r => r.contactId === id);
      const standing = standingOf(
        contact,
        identities.filter(i => i.contactId === id)
      );
      return [
        {
          contact,
          main: id === conversation.contactId,
          listed: Boolean(row) || id === conversation.contactId,
          ...standing,
          invitedAt: row?.invitedAt ?? null,
          removedAt: row?.removedAt ?? null,
          email: row?.email ?? null,
          locked:
            row !== undefined &&
            isLocked(row) &&
            !(standing.proven && row.email === contact.email?.toLowerCase()),
        },
      ];
    });
  }

  /** The people of a conversation, with the conversation locked so two changes to them take turns. */
  async function lockPeople(
    conversationId: string,
    tx: DatabaseAdapter,
    also?: string
  ) {
    const conversation = await tx.findOne<Row<'conversation'>>('conversation', {
      where: eq('id', conversationId),
      forUpdate: true,
    });
    return conversation && !conversation.mergedIntoId
      ? peopleOf(conversation, tx, also)
      : null;
  }

  /**
   * Runs `work` in a transaction that holds the conversations matching `where`,
   * before it locks anyone in them: whoever writes in a conversation holds it
   * while the message waits for its author, so the other way round the two
   * deadlock. They still can over a conversation that matches only since; then
   * one of them fails whole.
   */
  async function holdingConversations<T>(
    where: Where,
    work: (tx: DatabaseAdapter) => Promise<T>
  ): Promise<T> {
    // Read before the transaction: MySQL would show the rest of it the
    // database as of this read, not as of the locks.
    const conversations = await adapter.findMany<{ id: string }>(
      'conversation',
      { where, orderBy: [{ field: 'id' }], select: ['id'] }
    );
    return adapter.transaction(async tx => {
      for (const part of chunks(conversations)) {
        await tx.findMany('conversation', {
          where: oneOf(
            'id',
            part.map(c => c.id)
          ),
          orderBy: [{ field: 'id' }],
          select: ['id'],
          forUpdate: true,
        });
      }
      return work(tx);
    });
  }

  /**
   * Runs `work` with the contacts locked, and before them the conversations
   * they are on. `within` is the transaction of a `work` that is running
   * already.
   */
  async function withLockedContacts<T>(
    ids: string[],
    work: (contacts: Row<'contact'>[], tx: DatabaseAdapter) => Promise<T>,
    within?: DatabaseAdapter
  ): Promise<T> {
    const locked = async (tx: DatabaseAdapter) => {
      const contacts = await tx.findMany<Row<'contact'>>('contact', {
        where: oneOf('id', ids),
        orderBy: [{ field: 'id' }],
        forUpdate: true,
      });
      return work(contacts, tx);
    };
    if (within) return locked(within);
    const theirs = oneOf('contactId', ids);
    return holdingConversations(
      or(theirs, inSelect('id', 'participant', 'conversationId', theirs)),
      locked
    );
  }

  /**
   * Makes the removal of a contact hold for one more address. A row names one,
   * so the next goes on the row of a new contact: one that is here already may
   * be someone else, whom an agent merged with whoever had the address.
   */
  async function keepOut(
    {
      conversationId,
      contactId,
      removedAt,
      email,
    }: Omit<Row<'participant'>, 'invitedAt'>,
    tx: DatabaseAdapter
  ) {
    const rows = await tx.findMany<Row<'participant'>>('participant', {
      where: eq('conversationId', conversationId),
    });
    const own = rows.find(r => r.contactId === contactId);
    if (!own?.removedAt || !email) return;
    if (rows.some(r => r.removedAt && r.email === email)) return;
    if (!own.email) {
      await tx.updateMany(
        'participant',
        and(eq('conversationId', conversationId), eq('contactId', contactId)),
        { email }
      );
      return;
    }
    const holder = await createStore(tx, options).createContact(
      { name: null, email },
      { channel: 'email', externalId: email, verified: false }
    );
    await tx.create('participant', {
      conversationId,
      contactId: holder.id,
      removedAt,
      email,
    });
  }

  /**
   * Someone removed while nobody had proved their address was removed alone.
   * Once they prove it, the removal holds for the address too.
   */
  async function nameRemovals(contactId: string, db = adapter) {
    const contact = await db.findOne<Row<'contact'>>('contact', {
      where: eq('id', contactId),
    });
    if (!contact?.email) return;
    const identities = await db.findMany<Row<'identity'>>('identity', {
      where: eq('contactId', contactId),
    });
    if (!standingOf(contact, identities).proven) return;
    await db.updateMany(
      'participant',
      and(eq('contactId', contactId), ne('removedAt', null), eq('email', null)),
      { email: contact.email.toLowerCase() }
    );
  }

  /** The rows that keep out whoever is one of `contacts` or goes by one of `addresses`. */
  async function keepingOut(contacts: string[], addresses: string[]) {
    const theirs =
      addresses.length > 0
        ? await idsOf('contact', oneOf('email', addresses))
        : [];
    return and(
      ne('removedAt', null),
      or(
        contacts.length > 0 && oneOf('contactId', contacts),
        addresses.length > 0 && oneOf('email', addresses),
        theirs.length > 0 && and(ne('email', null), oneOf('contactId', theirs))
      )
    );
  }

  /** The replies of a conversation still held, in the order they go out. */
  async function heldIn(conversationId: string, db = adapter) {
    return db.findMany<Held>('message', {
      where: and(eq('conversationId', conversationId), ne('deliverAt', null)),
      orderBy: [{ field: 'deliverAt' }],
    });
  }

  /**
   * When a reply reaches the customer: at the time an agent chose, but no
   * sooner than one sent without it would. A null `deliverAt` is at once.
   */
  async function arrival(
    conversation: Row<'conversation'>,
    held: Held[],
    chosen: Date | undefined,
    tx: DatabaseAdapter
  ) {
    const now = clock();
    const soonest = deliveryTime({
      waitingSince: waitsSince(
        conversation,
        conversation.status === 'resolved'
          ? await lastWord(conversation.id, tx)
          : null
      ),
      minimumMs: minimumWait(conversation),
      lastHeld: held.filter(m => !m.timeChosen).at(-1)?.deliverAt ?? null,
      now,
    });
    return chosen && chosen > (soonest ?? now)
      ? { deliverAt: chosen, timeChosen: true }
      : { deliverAt: soonest, timeChosen: null };
  }

  /** What an agent's reply makes of the status that waits for the last held one: it answers the customer. */
  const heldAnswered = ({ status, heldStatus }: Row<'conversation'>) =>
    // A reply to a resolved conversation leaves it resolved.
    heldStatus === 'resolved'
      ? {}
      : {
          heldStatus: status === 'resolved' ? 'resolved' : 'pending',
          heldStatusBy: null,
        };

  /** The last public word of a person in it, which is no automated message. */
  async function lastWord(conversationId: string, db = adapter) {
    return db.findOne<Message>('message', {
      where: and(
        eq('conversationId', conversationId),
        eq('internal', false),
        eq('automation', null)
      ),
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
    });
  }

  /**
   * The time for what is written beside a held reply. Whether the one answers
   * the other goes by their times, and the servers' clocks can differ.
   */
  async function afterAll(conversationId: string, tx: DatabaseAdapter) {
    const newest = await tx.findOne<Message>('message', {
      where: eq('conversationId', conversationId),
      orderBy: [{ field: 'createdAt', direction: 'desc' }],
    });
    const now = clock();
    return newest && newest.createdAt >= now
      ? new Date(newest.createdAt.getTime() + 1)
      : now;
  }

  /** When the newest text among held replies was written, which need not be the last to go out. */
  const writtenAt = (held: Message[]) =>
    new Date(Math.max(...held.map(m => m.createdAt.getTime())));

  /** Locks the conversation of a held reply that has not gone out, or says why it cannot be changed. */
  async function lockHeld(
    conversationId: string,
    messageId: string,
    tx: DatabaseAdapter
  ) {
    const row = await tx.findOne<Row<'conversation'>>('conversation', {
      where: eq('id', conversationId),
      forUpdate: true,
    });
    const message = await tx.findOne<Message>('message', {
      where: and(eq('id', messageId), eq('conversationId', conversationId)),
    });
    if (!row || !message) return 'missing';
    // Due counts as sent: a reader may be showing it already.
    if (!message.deliverAt || message.deliverAt <= clock()) return 'sent';
    return { row, message: message as Held };
  }

  const store = {
    adapter,
    options,

    async findContactByIdentity(
      channel: IdentityChannel,
      externalId: string,
      { verifiedOnly }: { verifiedOnly: boolean }
    ): Promise<Contact | null> {
      const identity = await adapter.findOne<Row<'identity'>>('identity', {
        where: and(
          eq('channel', channel),
          eq('externalId', externalId),
          verifiedOnly && eq('verified', true)
        ),
        orderBy: [{ field: 'verified', direction: 'desc' }],
      });
      return identity ? get('contact', identity.contactId) : null;
    },

    /** Whose contact it is that proved an address, if any did. */
    async holderOf(email: string) {
      const identity = await adapter.findOne<Row<'identity'>>('identity', {
        where: and(
          eq('channel', 'email'),
          eq('externalId', email),
          eq('verified', true)
        ),
      });
      return identity?.contactId ?? null;
    },

    /**
     * The contact behind a visitor token, if the token was used recently;
     * each use keeps it alive for another `idleDays`. `confirmed` says that
     * this browser proved the contact's address with a code.
     */
    async findVisitor(tokenHash: string, idleDays: number) {
      const identity = await adapter.findOne<Row<'identity'>>('identity', {
        where: and(
          eq('channel', 'visitor'),
          eq('externalId', tokenHash),
          gt('lastUsedAt', ago(idleDays * DAY))
        ),
      });
      if (!identity) return null;
      // The widget polls; one write an hour is enough to measure idleness.
      await adapter.updateMany(
        'identity',
        and(eq('id', identity.id), lt('lastUsedAt', ago(HOUR))),
        { lastUsedAt: clock() }
      );
      const contact = await get('contact', identity.contactId);
      return contact && { contact, confirmed: identity.verified };
    },

    /** The widget polls; one write every few minutes is enough for "last seen". */
    async markContactSeen(id: string) {
      await adapter.updateMany(
        'contact',
        and(
          eq('id', id),
          or(eq('lastSeenAt', null), lt('lastSeenAt', ago(5 * MINUTE)))
        ),
        { lastSeenAt: clock() }
      );
    },

    async createContact(
      values: Tagged<'contact'>,
      identity?: IdentityInput
    ): Promise<Contact> {
      return adapter.transaction(async tx => {
        const { tags = [], ...rest } = values;
        const contact = await tx.create<Row<'contact'>>('contact', rest);
        if (tags.length > 0) await setTags('contact', contact.id, tags, tx);
        if (identity) {
          await tx.create('identity', { ...identity, contactId: contact.id });
        }
        return { ...contact, tags: [...new Set(tags)] };
      });
    },

    /** Whether a blocked contact holds this address, as its email or as one merged into it. */
    async isEmailBlocked(email: string) {
      return (
        (await adapter.count(
          'contact',
          and(
            eq('blocked', true),
            or(
              eq('email', email),
              inSelect(
                'id',
                'identity',
                'contactId',
                and(eq('channel', 'email'), eq('externalId', email))
              )
            )
          )
        )) > 0
      );
    },

    /**
     * Who to file something under that is addressed to `email`: whoever proved
     * the address, or else a contact nobody can sign in to. Someone who only
     * typed it into the widget or an account is never the answer.
     */
    async findContactForAddress(email: string) {
      const named = await adapter.findMany<Row<'identity'>>('identity', {
        where: and(eq('channel', 'email'), eq('externalId', email)),
      });
      const owner = named.find(i => i.verified);
      if (owner) return get('contact', owner.contactId);
      const candidates = new Map<string, Row<'contact'>>();
      for (const where of [
        eq('email', email),
        ...chunks(named.map(i => i.contactId)).map(ids => oneOf('id', ids)),
      ]) {
        for (const c of await adapter.findMany<Row<'contact'>>('contact', {
          where,
        })) {
          candidates.set(c.id, c);
        }
      }
      const reachable = new Set<string>();
      for (const ids of chunks([...candidates.keys()])) {
        for (const i of await adapter.findMany<Row<'identity'>>('identity', {
          where: and(
            oneOf('contactId', ids),
            oneOf('channel', ['host', 'visitor'])
          ),
        })) {
          reachable.add(i.contactId);
        }
      }
      const [oldest] = [...candidates.values()]
        .filter(c => !reachable.has(c.id))
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
      return oneWithTags('contact', oldest ?? null);
    },

    async addIdentity(contactId: string, identity: IdentityInput) {
      // Proving an address the contact already holds unverified upgrades it.
      await upsert(
        'identity',
        and(
          eq('channel', identity.channel),
          eq('externalId', identity.externalId),
          eq('contactId', contactId)
        ),
        identity.verified ? { verified: true } : {},
        { ...identity, contactId }
      );
      if (identity.verified) await nameRemovals(contactId);
    },

    async listIdentities(contactId: string) {
      return adapter.findMany<Row<'identity'>>('identity', {
        where: eq('contactId', contactId),
      });
    },

    async getContact(id: string) {
      return get('contact', id);
    },

    async updateContact(id: string, patch: Partial<Contact>) {
      const found = await patchTagged('contact', eq('id', id), id, patch);
      return found ? get('contact', id) : null;
    },

    async listContacts(filter: {
      query?: string;
      leadStage?: string;
      companyId?: string;
      limit?: number;
    }) {
      const q = filter.query?.trim();
      const where = and(
        q && or(contains('name', q), contains('email', q)),
        filter.leadStage && eq('leadStage', filter.leadStage),
        filter.companyId && eq('companyId', filter.companyId)
      );
      const limit = filter.limit ?? 100;
      const ids = caps.contactIdsByActivity
        ? await caps.contactIdsByActivity(where, limit)
        : // ponytail: newest first without the capability, not most recently active.
          (
            await adapter.findMany<{ id: string }>('contact', {
              where,
              orderBy: [{ field: 'createdAt', direction: 'desc' }],
              limit,
              select: ['id'],
            })
          ).map(r => r.id);
      if (ids.length === 0) return [];
      const contacts = new Map(
        (
          await withTags(
            'contact',
            await adapter.findMany<Row<'contact'>>('contact', {
              where: oneOf('id', ids),
            })
          )
        ).map(c => [c.id, c])
      );
      const conversations = await adapter.findMany<{
        contactId: string;
        lastMessageAt: Date;
        createdAt: Date;
        context: ConversationContext;
      }>('conversation', {
        where: oneOf('contactId', ids),
        select: ['contactId', 'lastMessageAt', 'createdAt', 'context'],
        orderBy: [{ field: 'createdAt' }],
      });
      const team = new Set(
        (
          await adapter.findMany<{ email: string | null }>('agent', {
            select: ['email'],
          })
        ).flatMap(a => (a.email ? [a.email.toLowerCase()] : []))
      );
      const identities = await adapter.findMany<Row<'identity'>>('identity', {
        where: oneOf('contactId', ids),
      });
      return ids.flatMap(id => {
        const contact = contacts.get(id);
        if (!contact) return [];
        const own = conversations.filter(c => c.contactId === id);
        return [
          {
            ...contact,
            /** Nobody proved their address: a visitor typed it, or the host does not vouch for it. */
            unconfirmed: standingOf(
              contact,
              identities.filter(i => i.contactId === id)
            ).alone,
            conversationCount: own.length,
            lastMessageAt: own.reduce<Date | null>(
              (max, c) => latest(max, c.lastMessageAt),
              null
            ),
            isTeam: Boolean(
              contact.email && team.has(contact.email.toLowerCase())
            ),
            firstContext: own[0]?.context ?? null,
          },
        ];
      });
    },

    /** Drops the tokens of browsers that only typed the contact's address. */
    async removeUnconfirmedVisitors(contactId: string) {
      await adapter.deleteMany(
        'identity',
        and(
          eq('contactId', contactId),
          eq('channel', 'visitor'),
          eq('verified', false)
        )
      );
    },

    /** Another address for a visitor who has proven none: one claim for another. */
    async replaceTypedEmail(contactId: string, email: string) {
      await adapter.transaction(async tx => {
        // Locked and read again: a code entered since has proven the address,
        // and a proven one is replaced only by a code for the new one.
        const contact = await tx.findOne('contact', {
          where: eq('id', contactId),
          forUpdate: true,
        });
        // Merged into another by a code entered in between.
        if (!contact) return;
        const held = await tx.findMany<Row<'identity'>>('identity', {
          where: eq('contactId', contactId),
          forUpdate: true,
        });
        if (held.some(i => i.verified)) return;
        await tx.deleteMany(
          'identity',
          and(eq('contactId', contactId), eq('channel', 'email'))
        );
        await tx.create('identity', {
          contactId,
          channel: 'email',
          externalId: email,
          verified: false,
        });
        await tx.updateMany('contact', eq('id', contactId), { email });
      });
    },

    /**
     * Moves everything `sourceId` owns onto `targetId`, then deletes the source.
     * The target keeps its own fields and takes the source's where it has none.
     */
    async mergeContacts(
      targetId: string,
      sourceId: string,
      within?: DatabaseAdapter
    ) {
      if (targetId === sourceId) return;
      const ids = [sourceId, targetId];
      const merge = async (locked: Row<'contact'>[], tx: DatabaseAdapter) => {
        const source = locked.find(r => r.id === sourceId);
        const target = locked.find(r => r.id === targetId);
        // SQL Server lets a new row point at a contact that is locked and not
        // written, and the purge below would delete a conversation opened now.
        await tx.updateMany('contact', eq('id', sourceId), {
          lastSeenAt: clock(),
        });
        const [ofSource, ofTarget] = [
          await idsOf('conversation', eq('contactId', sourceId), tx),
          await idsOf('conversation', eq('contactId', targetId), tx),
        ];
        // By id: to find them by their contact, SQL Server may go through the
        // whole table and wait for conversations that are nothing to do with it.
        for (const part of chunks(ofSource)) {
          await tx.updateMany('conversation', oneOf('id', part), {
            contactId: targetId,
          });
        }
        for (const model of ['message', 'activity', 'deal'] as const) {
          await tx.updateMany(model, eq('contactId', sourceId), {
            contactId: targetId,
          });
        }
        const sourceIn = await tx.findMany<Row<'participant'>>('participant', {
          where: eq('contactId', sourceId),
          // A removal under way must not be lost to the copy made here.
          forUpdate: true,
        });
        const out: Row<'participant'>[] = [];
        for (const { contactId: _, ...given } of sourceIn) {
          const both = and(
            eq('conversationId', given.conversationId),
            eq('contactId', targetId)
          );
          const own = await tx.findOne<Row<'participant'>>('participant', {
            where: both,
            forUpdate: true,
          });
          if (!own) {
            // Whichever of the two could read it, the merged person can.
            if (isLocked(given) && ofTarget.includes(given.conversationId)) {
              continue;
            }
            await tx.create('participant', { ...given, contactId: targetId });
          } else {
            const [open, other] =
              isLocked(own) && !isLocked(given) ? [given, own] : [own, given];
            const rest = isLocked(other) && !isLocked(open) ? open : other;
            // A removal on either side holds for the merged person, and for the
            // address it names.
            const removal = [open, rest].find(r => r.removedAt);
            await tx.updateMany('participant', both, {
              invitedAt: open.invitedAt ?? rest.invitedAt,
              email: removal ? removal.email : (open.email ?? rest.email),
              removedAt: removal?.removedAt ?? null,
            });
            if (rest.removedAt) out.push({ ...rest, contactId: targetId });
          }
        }
        const listed = new Set(sourceIn.map(p => p.conversationId));
        for (const part of chunks(ofSource.filter(id => !listed.has(id)))) {
          await tx.deleteMany(
            'participant',
            and(oneOf('conversationId', part), lockedFor(targetId, null))
          );
        }
        for (const part of chunks(sourceIn.map(p => p.conversationId))) {
          const events = await tx.findMany<ConversationEvent>(
            'conversation_event',
            {
              where: and(
                oneOf('kind', ['participant.added', 'participant.removed']),
                oneOf('conversationId', part)
              ),
            }
          );
          for (const event of events) {
            if (event.data.contactId !== sourceId) continue;
            await tx.updateMany('conversation_event', eq('id', event.id), {
              data: { ...event.data, contactId: targetId },
            });
          }
        }
        if (sourceIn.length > 0) {
          for (const job of await tx.findMany<Job>('job', {
            where: eq('kind', 'notify-added'),
          })) {
            if (job.payload.contactId !== sourceId) continue;
            await tx.updateMany('job', eq('id', job.id), {
              payload: { ...job.payload, contactId: targetId },
            });
          }
        }
        // Identities move rather than copy: a copied verified row would collide
        // with its own original and be skipped. A visitor token proves nothing
        // about the merged person, unless a code confirmed the one address both
        // sides go by; beside a host identity it would be a way around the
        // host's sign-in.
        const both = oneOf('contactId', [sourceId, targetId]);
        const sameProof =
          source?.email &&
          source.email === target?.email &&
          (await tx.count('identity', and(both, eq('channel', 'host')))) === 0;
        await tx.deleteMany(
          'identity',
          and(
            both,
            eq('channel', 'visitor'),
            sameProof && eq('verified', false)
          )
        );
        const held = await tx.findMany<Row<'identity'>>('identity', {
          where: eq('contactId', targetId),
        });
        for (const identity of await tx.findMany<Row<'identity'>>('identity', {
          where: eq('contactId', sourceId),
        })) {
          const twin = held.find(
            t =>
              t.channel === identity.channel &&
              t.externalId === identity.externalId
          );
          if (!twin) continue;
          await tx.deleteMany('identity', eq('id', identity.id));
          if (identity.verified && !twin.verified) {
            await tx.updateMany('identity', eq('id', twin.id), {
              verified: true,
            });
          }
        }
        await tx.updateMany('identity', eq('contactId', sourceId), {
          contactId: targetId,
        });
        // Read before the purge, which takes the source's tags with it.
        const tagged = await withTags('contact', locked, tx);
        await purge('contact', [sourceId], tx);
        // Not before: the source's own row still names the address until then.
        for (const row of out) await keepOut(row, tx);
        if (source && target) {
          await tx.updateMany('contact', eq('id', targetId), {
            email: target.email ?? source.email,
            name: target.name ?? source.name,
            companyId: target.companyId ?? source.companyId,
            leadStage: target.leadStage ?? source.leadStage,
            locale: target.locale ?? source.locale,
            custom: { ...source.custom, ...target.custom },
            // A block on either side holds for the merged person.
            blocked: target.blocked || source.blocked,
            lastSeenAt: latest(target.lastSeenAt, source.lastSeenAt),
          });
          const tagsOf = (id: string) =>
            tagged.find(r => r.id === id)?.tags ?? [];
          if (tagsOf(sourceId).length > 0) {
            await setTags(
              'contact',
              targetId,
              [...tagsOf(targetId), ...tagsOf(sourceId)],
              tx
            );
          }
        }
        await nameRemovals(targetId, tx);
      };
      await withLockedContacts(ids, merge, within);
    },

    /**
     * The host vouches for the address of an account that is here already. The
     * account keeps its contact, and whoever proved the address before joins
     * it, unless that is another account. True when the contact has changed.
     */
    async claimAddress(contactId: string, email: string) {
      const owner = await adapter.findOne<Row<'identity'>>('identity', {
        where: and(
          eq('channel', 'email'),
          eq('externalId', email),
          eq('verified', true)
        ),
      });
      if (owner?.contactId === contactId) return false;
      if (!owner) {
        await store.addIdentity(contactId, {
          channel: 'email',
          externalId: email,
          verified: true,
        });
        return true;
      }
      const ids = [contactId, owner.contactId];
      return withLockedContacts(ids, async (contacts, tx) => {
        // Read again under the lock: a code may have moved them to another
        // address since, and then their conversations are not this account's.
        const held = await tx.findMany<Row<'identity'>>('identity', {
          where: eq('contactId', owner.contactId),
          forUpdate: true,
        });
        if (
          contacts.length < 2 ||
          !held.some(i => i.id === owner.id && i.verified) ||
          held.some(i => i.channel === 'host')
        ) {
          return false;
        }
        await store.mergeContacts(contactId, owner.contactId, tx);
        return true;
      });
    },

    /**
     * The browser holding `tokenHash` proved `email` with a code: it becomes the
     * contact's address and what the browser wrote before counts as verified.
     * The contact joins one that proved the address earlier, but never one with
     * a host identity: a code must not open what the host's sign-in guards.
     * False when the token no longer opens the contact.
     */
    async confirmVisitor(contactId: string, tokenHash: string, email: string) {
      // Read before the transaction: MySQL would show the rest of it the
      // database as of this read, not as of the locks.
      const proven = await adapter.findMany<Row<'identity'>>('identity', {
        where: and(
          eq('verified', true),
          or(
            and(eq('channel', 'email'), eq('externalId', email)),
            and(
              eq('channel', 'visitor'),
              inSelect('contactId', 'contact', 'id', eq('email', email))
            )
          )
        ),
      });
      const ids = [...new Set([contactId, ...proven.map(i => i.contactId)])];
      // Locked before the identities are read, so a sign-up that turns one of
      // them into a host contact is either seen here or waits for this.
      return withLockedContacts(ids, async (contacts, tx) => {
        const held = await tx.findMany<Row<'identity'>>('identity', {
          where: oneOf('contactId', ids),
          forUpdate: true,
        });
        /** The identity named, or without an id any verified one of the channel. */
        const has = (
          id: string,
          channel: IdentityChannel,
          externalId?: string
        ) =>
          held.find(
            i =>
              i.contactId === id &&
              i.channel === channel &&
              (externalId === undefined
                ? i.verified
                : i.externalId === externalId)
          );
        const signedIn = (id: string) =>
          held.some(i => i.contactId === id && i.channel === 'host');
        const contact = contacts.find(c => c.id === contactId);
        const token = has(contactId, 'visitor', tokenHash);
        if (!contact || !token || signedIn(contactId)) return false;

        if (!token.verified) {
          await tx.updateMany('identity', eq('id', token.id), {
            verified: true,
          });
          await tx.updateMany('message', eq('contactId', contactId), {
            verified: true,
          });
        }
        if (contact.email !== email) {
          // Whoever holds the old mailbox later must not find this contact by
          // it, and another browser that proved the old address not the new one.
          await tx.deleteMany(
            'identity',
            and(
              eq('contactId', contactId),
              or(
                and(eq('channel', 'email'), eq('externalId', contact.email)),
                and(eq('channel', 'visitor'), ne('id', token.id))
              )
            )
          );
          await tx.updateMany('contact', eq('id', contactId), { email });
        }
        const owner = held.find(
          i => i.channel === 'email' && i.externalId === email && i.verified
        );
        const own = has(contactId, 'email', email);
        // One contact at a time holds an address as verified.
        const verified = !owner || owner.contactId === contactId;
        if (!own) {
          await tx.create('identity', {
            contactId,
            channel: 'email',
            externalId: email,
            verified,
          });
        } else if (verified && !own.verified) {
          await tx.updateMany('identity', eq('id', own.id), { verified });
        }

        const target = contacts
          .filter(
            c =>
              c.id !== contactId &&
              c.email === email &&
              (has(c.id, 'email', email)?.verified || has(c.id, 'visitor')) &&
              !signedIn(c.id)
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
        if (target) await store.mergeContacts(target.id, contactId, tx);
        else await nameRemovals(contactId, tx);
        return true;
      });
    },

    /** Conversations still being worked of a company, by its id in the host app, or of a contact, by address. */
    async openConversationsOf({
      externalOrgId,
      email,
    }: {
      externalOrgId?: string;
      email?: string;
    }) {
      const company = externalOrgId
        ? await adapter.findOne<Row<'company'>>('company', {
            where: eq('externalOrgId', externalOrgId),
          })
        : null;
      const contacts = email
        ? await adapter.findMany<Row<'identity'>>('identity', {
            where: and(eq('channel', 'email'), eq('externalId', email)),
          })
        : [];
      const owners = [
        ...(company ? [eq('companyId', company.id)] : []),
        ...(contacts.length
          ? [
              oneOf(
                'contactId',
                contacts.map(c => c.contactId)
              ),
            ]
          : []),
      ];
      if (owners.length === 0) return [];
      return withTags(
        'conversation',
        await adapter.findMany<Row<'conversation'>>('conversation', {
          where: and(
            ne('status', 'resolved'),
            eq('mergedIntoId', null),
            or(...owners)
          ),
          orderBy: [{ field: 'createdAt' }],
          limit: 1000,
        })
      );
    },

    /** Without a resolved name, a new company is named by its id and a known one keeps its name. */
    async upsertCompany(
      externalOrgId: string,
      name: string | null
    ): Promise<Company> {
      await upsert(
        'company',
        eq('externalOrgId', externalOrgId),
        name ? { name } : {},
        { externalOrgId, name: name ?? externalOrgId }
      );
      const row = await adapter.findOne<Row<'company'>>('company', {
        where: eq('externalOrgId', externalOrgId),
      });
      const company = await oneWithTags('company', row);
      if (!company) throw new Error('Expected the company');
      return company;
    },

    async createCompany(values: Tagged<'company'>): Promise<Company> {
      const { tags = [], ...rest } = values;
      const company = await adapter.create<Row<'company'>>('company', rest);
      if (tags.length > 0) await setTags('company', company.id, tags);
      return { ...company, tags: [...new Set(tags)] };
    },

    async companiesByExternalOrgIds(ids: string[]): Promise<Company[]> {
      const rows: Row<'company'>[] = [];
      for (const part of chunks(ids)) {
        rows.push(
          ...(await adapter.findMany<Row<'company'>>('company', {
            where: oneOf('externalOrgId', part),
          }))
        );
      }
      return withTags('company', rows);
    },

    async getCompany(id: string) {
      return get('company', id);
    },

    /** The oldest company with this name, ignoring case. */
    async findCompanyByName(name: string) {
      const row = await adapter.findOne<Row<'company'>>('company', {
        where: { field: 'name', value: name, insensitive: true },
        orderBy: [{ field: 'createdAt' }],
      });
      return oneWithTags('company', row);
    },

    async findCompanyByDomain(domain: string) {
      const row = await adapter.findOne<Row<'company'>>('company', {
        where: eq('domain', domain),
      });
      return oneWithTags('company', row);
    },

    async updateCompany(id: string, patch: Partial<Company>) {
      const found = await patchTagged('company', eq('id', id), id, patch);
      return found ? get('company', id) : null;
    },

    async listCompanies(filter: {
      query?: string;
      leadStage?: string;
      limit?: number;
    }) {
      const q = filter.query?.trim();
      return withTags(
        'company',
        await adapter.findMany<Row<'company'>>('company', {
          where: and(
            q && or(contains('name', q), contains('domain', q)),
            filter.leadStage && eq('leadStage', filter.leadStage)
          ),
          orderBy: [{ field: 'name' }],
          limit: filter.limit ?? 100,
        })
      );
    },

    async touchAgent(user: {
      externalUserId: string;
      name?: string | null;
      email?: string | null;
      avatarUrl?: string | null;
      role?: AgentRole;
    }): Promise<Agent> {
      const profile = {
        name: user.name ?? null,
        email: user.email ?? null,
        avatarUrl: user.avatarUrl ?? null,
        role: user.role ?? 'agent',
      };
      await upsert(
        'agent',
        eq('externalUserId', user.externalUserId),
        { ...profile, lastSeenAt: clock(), deactivatedAt: null },
        { externalUserId: user.externalUserId, ...profile }
      );
      const agent = await adapter.findOne<Agent>('agent', {
        where: eq('externalUserId', user.externalUserId),
      });
      if (!agent) throw new Error('Expected the agent');
      return agent;
    },

    async listAgents() {
      return adapter.findMany<Agent>('agent', {
        where: eq('deactivatedAt', null),
        orderBy: [{ field: 'name', nulls: 'last' }],
      });
    },

    /** Those of `ids` who are still on the team. */
    async activeAgents(ids: string[]) {
      const found: Agent[] = [];
      for (const part of chunks(ids)) {
        found.push(
          ...(await adapter.findMany<Agent>('agent', {
            where: and(oneOf('id', part), eq('deactivatedAt', null)),
            orderBy: [{ field: 'name', nulls: 'last' }],
          }))
        );
      }
      return found;
    },

    async hasSupervisors() {
      return (
        (await adapter.count(
          'agent',
          and(eq('deactivatedAt', null), eq('role', 'supervisor'))
        )) > 0
      );
    },

    /** Agents still mailed: not removed, and in the agent UI within `idleDays`. */
    async mailableAgents(idleDays: number) {
      return adapter.findMany<Agent>('agent', {
        where: and(
          eq('deactivatedAt', null),
          gt('lastSeenAt', ago(idleDays * DAY))
        ),
        orderBy: [{ field: 'name', nulls: 'last' }],
      });
    },

    /** Deactivates the agent and hands their conversations back to the team. */
    async deactivateAgent(externalUserId: string) {
      const theirs = inSelect(
        'assigneeId',
        'agent',
        'id',
        eq('externalUserId', externalUserId)
      );
      await holdingConversations(theirs, async tx => {
        const agent = await tx.findOne<Agent>('agent', {
          where: and(
            eq('externalUserId', externalUserId),
            eq('deactivatedAt', null)
          ),
          forUpdate: true,
        });
        if (!agent) return;
        await tx.updateMany('agent', eq('id', agent.id), {
          deactivatedAt: clock(),
        });
        // Read without a lock: SQL Server has no index to find them by and would
        // lock every conversation it looks at.
        const assigned = eq('assigneeId', agent.id);
        for (const id of await idsOf('conversation', assigned, tx)) {
          const handedBack = await tx.updateMany(
            'conversation',
            and(eq('id', id), assigned),
            { assigneeId: null }
          );
          if (handedBack === 0) continue;
          await tx.create('conversation_event', {
            conversationId: id,
            kind: 'assigneeId',
            data: { from: agent.id, to: null },
          });
        }
      });
    },

    async getSetting<T>(key: string): Promise<T | null> {
      const row = await adapter.findOne<Row<'setting'>>('setting', {
        where: eq('key', key),
      });
      return (row?.value as T | undefined) ?? null;
    },

    /** Stores the value unless the key already has one. */
    async addSetting(key: string, value: unknown) {
      await upsert('setting', eq('key', key), {}, { key, value });
    },

    async setSetting(key: string, value: unknown) {
      await upsert(
        'setting',
        eq('key', key),
        { value, updatedAt: clock() },
        { key, value }
      );
    },

    async setAgentAway(id: string, awayUntil: Date | null) {
      await adapter.updateMany('agent', eq('id', id), { awayUntil });
    },

    async getAgent(id: string) {
      return adapter.findOne<Agent>('agent', { where: eq('id', id) });
    },

    /** The active agent with this host user id. */
    async findAgentByUserId(externalUserId: string) {
      return adapter.findOne<Agent>('agent', {
        where: and(
          eq('externalUserId', externalUserId),
          eq('deactivatedAt', null)
        ),
      });
    },

    /** One cheap query, so a health check can tell the database is there. */
    async ping() {
      await adapter.count('counter');
    },

    async getActiveAgent(id: string) {
      return adapter.findOne<Agent>('agent', {
        where: and(eq('id', id), eq('deactivatedAt', null)),
      });
    },

    /**
     * A conversation with its first message. From a customer it opens with
     * them waiting; from an agent it opens pending, with the customer's turn.
     * Deadlines come from the SLA policy unless `sla` is off, as for an import.
     */
    async createConversation(
      values: Omit<Tagged<'conversation'>, 'number' | 'code'>,
      firstMessage: {
        body: string;
        contactId?: string;
        agentId?: string;
        verified?: boolean;
        emailMessageId?: string;
      },
      {
        sla = true,
        prompt,
        event,
      }: {
        sla?: boolean;
        /** The automated message the first one answers. */
        prompt?: { id: string; text: string };
        /** Written with the conversation, for its timeline. */
        event?: Omit<Insert<'conversation_event'>, 'conversationId'>;
      } = {}
    ): Promise<{ conversation: Conversation; message: Message }> {
      return adapter.transaction(async tx => {
        const { tags = [], ...given } = values;
        const rest = { priority: defaultPriority, ...given };
        const byAgent = Boolean(firstMessage.agentId);
        // The conversation, its first message and its wait start together.
        const now = clock();
        const status = rest.status ?? (byAgent ? 'pending' : 'open');
        const conversation = await tx.create<Row<'conversation'>>(
          'conversation',
          {
            createdAt: now,
            lastMessageAt: now,
            waitingSince: byAgent ? null : now,
            ...(byAgent && { firstRespondedAt: now }),
            ...rest,
            status,
            ...(await nextReference(tx)),
            ...(sla &&
              slaStart(
                slaClock({
                  inbox: rest.inbox,
                  tier: rest.tier ?? null,
                  priority: rest.priority,
                }),
                now,
                { status, awaitingResponse: !byAgent }
              )),
          }
        );
        if (tags.length > 0) {
          await setTags('conversation', conversation.id, tags, tx);
        }
        if (prompt) {
          await tx.create('message', {
            conversationId: conversation.id,
            authorType: 'system',
            contactId: firstMessage.contactId ?? null,
            automation: prompt.id,
            body: prompt.text,
            createdAt: new Date(now.getTime() - 1),
          });
        }
        const message = await tx.create<Message>('message', {
          conversationId: conversation.id,
          authorType: byAgent ? 'agent' : 'contact',
          contactId: byAgent ? null : (firstMessage.contactId ?? null),
          agentId: firstMessage.agentId ?? null,
          body: firstMessage.body,
          verified: byAgent ? null : (firstMessage.verified ?? null),
          emailMessageId: firstMessage.emailMessageId ?? null,
          createdAt: conversation.createdAt,
        });
        if (event) {
          await tx.create('conversation_event', {
            createdAt: now,
            ...event,
            conversationId: conversation.id,
          });
        }
        return {
          conversation: { ...conversation, tags: [...new Set(tags)] },
          message,
        };
      });
    },

    async countWritten(contactId: string) {
      return adapter.count(
        'message',
        and(eq('contactId', contactId), eq('authorType', 'contact'))
      );
    },

    /** When each of these automated messages was last sent to the contact, by its rule. */
    async automatedFor(contactId: string, rules: string[]) {
      const rows = await adapter.findMany<Message>('message', {
        where: and(oneOf('automation', rules), eq('contactId', contactId)),
        orderBy: [{ field: 'createdAt', direction: 'asc' }],
      });
      return new Map(rows.map(m => [m.automation as string, m.createdAt]));
    },

    /**
     * Says in a conversation what a rule has to say, and nothing on the
     * conversation moves. Null once the rule has said it as often as it may:
     * `since` is null for ever, and `person` counts wherever they were told.
     */
    async addAutomated(
      conversationId: string,
      {
        id,
        text,
        contactId,
        after,
        person,
        since,
      }: {
        id: string;
        text: string;
        /** Who wrote the message it follows. */
        contactId: string;
        /** The message it follows. */
        after: Date;
        person: boolean;
        since: Date | null;
      }
    ): Promise<Message | null> {
      return adapter.transaction(async tx => {
        const conversation = await tx.findOne<Row<'conversation'>>(
          'conversation',
          { where: eq('id', conversationId), forUpdate: true }
        );
        // Merged since, and the message it follows went along.
        if (!conversation || conversation.mergedIntoId) return null;
        // They may be writing in another conversation at this moment. After the
        // conversation, as `appendMessage` takes them, or the two deadlock.
        if (person) {
          await tx.findOne('contact', {
            where: eq('id', contactId),
            forUpdate: true,
          });
        }
        const said = await tx.count(
          'message',
          and(
            eq('automation', id),
            person
              ? eq('contactId', contactId)
              : eq('conversationId', conversationId),
            since ? gt('createdAt', since) : undefined
          )
        );
        if (said > 0) return null;
        return tx.create<Message>('message', {
          conversationId,
          authorType: 'system',
          contactId,
          automation: id,
          body: text,
          createdAt: new Date(Math.max(clock().getTime(), after.getTime() + 1)),
        });
      });
    },

    /** A message as it is, for an import; nothing on the conversation moves. */
    async createMessage(values: Insert<'message'>) {
      return adapter.create<Message>('message', values);
    },

    async getConversation(id: string) {
      return get('conversation', id);
    },

    async getConversationByNumber(number: number) {
      const row = await adapter.findOne<Row<'conversation'>>('conversation', {
        where: eq('number', number),
      });
      return oneWithTags('conversation', row);
    },

    /** By what follows the prefix in its reference: `1042` or `321T-345S`. */
    async getConversationByReference(code: string) {
      const row = await adapter.findOne<Row<'conversation'>>('conversation', {
        where: byReference(code),
      });
      return oneWithTags('conversation', row);
    },

    /**
     * Moves the source's messages and attachments onto the target, makes its
     * customer and participants participants of the target, and resolves the
     * source as merged. A visitor who only typed an address, on either side,
     * finds the target locked: what the other side holds may be a stranger's
     * whose address they typed. An account that claims the address of someone
     * on the other side is no better known, so it finds it locked as well.
     *
     * Nothing happens, and the answer says why, when either side was merged
     * first or has a held reply, when a customer goes by another address than
     * the agent has `seen`, when someone removed from one side can read the
     * other, since which of the two was meant is an agent's call, or when what
     * was written behind the host's sign-in would end up with someone a code
     * is enough for.
     */
    async mergeConversation(
      sourceId: string,
      targetId: string,
      agentId: string,
      references: { source: string; target: string },
      seen?: { source: string | null; target: string | null }
    ) {
      return adapter.transaction(async tx => {
        const rows = await tx.findMany<Row<'conversation'>>('conversation', {
          where: oneOf('id', [sourceId, targetId]),
          orderBy: [{ field: 'id' }],
          forUpdate: true,
        });
        const source = rows.find(r => r.id === sourceId);
        const target = rows.find(r => r.id === targetId);
        if (!source || !target || source.mergedIntoId || target.mergedIntoId) {
          return 'merged';
        }
        // Two waits and two sets of held replies have no one order to go out in.
        if (source.heldUntil || target.heldUntil) return 'held';
        const [from, into] = [
          await peopleOf(source, tx),
          await peopleOf(target, tx),
        ];
        const addressOf = (side: Person[]) =>
          side.find(p => p.main)?.contact.email?.toLowerCase() ?? null;
        if (
          seen &&
          (addressOf(from) !== (seen.source?.toLowerCase() ?? null) ||
            addressOf(into) !== (seen.target?.toLowerCase() ?? null))
        ) {
          return 'changed';
        }
        const clashes = (a: Person[], b: Person[]) =>
          a.some(p => b.some(o => !o.removedAt && keepsOut(p, o)));
        if (clashes(from, into) || clashes(into, from)) return 'removed';
        // Its own contact decides whether `openToCode` holds for the result.
        const behindSignIn = (c: Row<'conversation'>, side: Person[]) =>
          c.sharedWithCompany || side.some(p => p.main && p.account);
        if (behindSignIn(source, from) && !behindSignIn(target, into)) {
          return 'direction';
        }
        await tx.updateMany('message', eq('conversationId', sourceId), {
          conversationId: targetId,
        });
        await tx.updateMany('attachment', eq('conversationId', sourceId), {
          conversationId: targetId,
        });
        for (const id of new Set([...from, ...into].map(p => p.contact.id))) {
          const [a, b] = [from, into].map(side =>
            side.find(p => p.contact.id === id)
          );
          const person = (b ?? a) as Person;
          const address = person.contact.email?.toLowerCase();
          const claimed =
            address !== undefined &&
            (a ? into : from).some(
              o =>
                o.contact.id !== id &&
                o.contact.email?.toLowerCase() === address
            );
          // An agent let them in by an address they have since swapped, and
          // proving the new one says nothing about the one that was trusted.
          const swapped =
            person.reachable &&
            !person.account &&
            person.email !== null &&
            person.email !== address;
          const lock =
            !person.removedAt &&
            (a?.locked ||
              b?.locked ||
              ((!a || !b) &&
                (swapped || (person.alone && (!person.account || claimed)))));
          if (b && !lock) continue;
          const locks = [a, b].flatMap(p => (p?.locked ? [p.email ?? ''] : []));
          await tx.deleteMany(
            'participant',
            and(eq('conversationId', targetId), eq('contactId', id))
          );
          await tx.create('participant', {
            conversationId: targetId,
            contactId: id,
            ...(lock
              ? {
                  invitedAt: null,
                  removedAt: null,
                  // What they went by when an agent last looked at them. No
                  // one address proves two, so then only an agent opens it.
                  email:
                    locks.length > 0
                      ? locks.every(email => email === locks[0])
                        ? locks[0]
                        : ''
                      : person.email || (address ?? ''),
                }
              : {
                  invitedAt: person.invitedAt,
                  removedAt: person.removedAt,
                  email: person.email,
                }),
          });
        }
        for (const { contact, removedAt, email } of from) {
          if (!removedAt) continue;
          await keepOut(
            {
              conversationId: targetId,
              contactId: contact.id,
              removedAt,
              email,
            },
            tx
          );
        }
        const now = clock();
        await tx.updateMany('conversation', eq('id', sourceId), {
          mergedIntoId: targetId,
          status: 'resolved',
          resolvedAt: source.resolvedAt ?? now,
          waitingSince: null,
          snoozedUntil: null,
          ...slaPatch(slaClock(source), source, { status: 'resolved' }, now),
        });
        // An unanswered customer message moves with the source, so the target
        // takes over its wait and opens, as it would had they written there.
        const waiting =
          source.waitingSince &&
          (!target.waitingSince || source.waitingSince < target.waitingSince)
            ? source.waitingSince
            : target.waitingSince;
        const opens =
          source.status === 'open' &&
          source.waitingSince !== null &&
          target.status !== 'open';
        const status = opens ? 'open' : source.status;
        const reopen =
          opens ||
          (source.status !== 'resolved' && target.status === 'resolved');
        await tx.updateMany('conversation', eq('id', targetId), {
          lastMessageAt: latest(target.lastMessageAt, source.lastMessageAt),
          waitingSince: waiting,
          ...(reopen
            ? {
                status,
                resolvedAt: null,
                snoozedUntil: null,
                ...slaPatch(
                  slaClock(target),
                  target,
                  { status, customerWrote: opens },
                  now
                ),
              }
            : {}),
        });
        await tx.create('conversation_event', {
          conversationId: sourceId,
          agentId,
          kind: 'merged.into',
          data: { conversationId: targetId, reference: references.target },
          createdAt: now,
        });
        await tx.create('conversation_event', {
          conversationId: targetId,
          agentId,
          kind: 'merged.from',
          data: { conversationId: sourceId, reference: references.source },
          createdAt: now,
        });
        return true;
      });
    },

    /** Whether `openToCode` lets a visitor known by a code see it as a participant. */
    async isOpenToCode(conversationId: string) {
      return (
        (await adapter.count(
          'conversation',
          and(eq('id', conversationId), openToCode)
        )) > 0
      );
    },

    /** Every row of the conversation, those of removed people included. */
    async participantRows(conversationId: string) {
      return adapter.findMany<Row<'participant'>>('participant', {
        where: eq('conversationId', conversationId),
      });
    },

    /** Whether an agent removed them, by any contact or address of theirs. */
    async isKeptOut(
      conversationId: string,
      contacts: string[],
      addresses: string[]
    ) {
      if (contacts.length + addresses.length === 0) return false;
      return (
        (await adapter.count(
          'participant',
          and(
            eq('conversationId', conversationId),
            await keepingOut(contacts, addresses)
          )
        )) > 0
      );
    },

    /** True when the contact was not a participant before. One whom an agent removed stays removed. */
    async addParticipant(conversationId: string, contactId: string) {
      const known = async () =>
        (await adapter.count(
          'participant',
          and(eq('conversationId', conversationId), eq('contactId', contactId))
        )) > 0;
      if (await known()) return false;
      try {
        await adapter.create('participant', { conversationId, contactId });
        return true;
      } catch (error) {
        if (await known()) return false;
        throw error;
      }
    },

    /** Everyone on a conversation, its own contact first and removed people included. */
    async listPeople(conversation: Conversation) {
      return peopleOf(conversation);
    },

    /**
     * An agent lets a contact in, or back in: a removal of the same person is
     * lifted, and so is a lock. Of someone who went by this address when they
     * were removed and goes by another now, only the address is let in. Nobody
     * can sign in to a contact that is only an address, so there the row holds
     * for whoever proves it. False when they are in already;
     * `kept-out` when they claim an address whose holder was removed, as they
     * would stay out with it.
     */
    async invite(
      conversationId: string,
      contact: Contact
    ): Promise<'added' | 'restored' | 'kept-out' | false> {
      return adapter.transaction(async tx => {
        const people = await lockPeople(conversationId, tx, contact.id);
        const own = people?.find(p => p.contact.id === contact.id);
        if (!people || !own) return false;
        if (
          own.alone &&
          own.contact.email !== null &&
          people
            .flatMap(removedAddresses)
            .includes(own.contact.email.toLowerCase())
        ) {
          return 'kept-out';
        }
        const same = people.filter(p => p.listed && samePerson(p, own));
        const out = same.filter(p => p.removedAt || p.locked);
        const renamed = people.filter(
          p => keepsOut(p, own) && !samePerson(p, own)
        );
        if (same.length > 0 && out.length + renamed.length === 0) return false;
        const now = clock();
        for (const person of renamed) {
          await tx.updateMany(
            'participant',
            and(
              eq('conversationId', conversationId),
              eq('contactId', person.contact.id)
            ),
            { email: person.contact.email?.toLowerCase() ?? null }
          );
        }
        // Whoever only typed an address can change it, so the row keeps the one
        // the agent let in; the next merge locks it for that one.
        const addressOn = (p: Person) =>
          p.locked
            ? p.email
            : p.reachable && (p.account || !p.alone)
              ? null
              : (p.contact.email?.toLowerCase() ?? null);
        for (const person of out) {
          await tx.updateMany(
            'participant',
            and(
              eq('conversationId', conversationId),
              eq('contactId', person.contact.id)
            ),
            { removedAt: null, invitedAt: now, email: addressOn(person) }
          );
        }
        if (!own.listed) {
          await tx.create('participant', {
            conversationId,
            contactId: contact.id,
            invitedAt: now,
            email: addressOn(own),
          });
        }
        return out.length > 0 || own.listed ? 'restored' : 'added';
      });
    },

    /**
     * Keeps a person out from now on: the contact named and every other on the
     * conversation with the same address. The contact need not be on it, as a
     * colleague reads what is shared with their company. False when they were out.
     */
    async removePerson(conversationId: string, contactId: string) {
      return adapter.transaction(async tx => {
        const people = (await lockPeople(conversationId, tx, contactId)) ?? [];
        const own = people.find(p => p.contact.id === contactId);
        const same = people.filter(p => own && samePerson(p, own));
        if (same.every(p => p.removedAt)) return false;
        const now = clock();
        for (const person of same) {
          // Out already, by the address that removal holds for.
          if (person.removedAt) continue;
          const { id, email } = person.contact;
          // An address someone only typed keeps nobody else out.
          const values = {
            removedAt: now,
            email: person.alone ? null : (email?.toLowerCase() ?? null),
          };
          const written = await tx.updateMany(
            'participant',
            and(eq('conversationId', conversationId), eq('contactId', id)),
            values
          );
          if (!written) {
            await tx.create('participant', {
              conversationId,
              contactId: id,
              ...values,
            });
          }
        }
        return true;
      });
    },

    async recordEvents(values: Insert<'conversation_event'>[]) {
      // One time for the batch, so their order stays the order of `kind`.
      const now = clock();
      for (const value of values) {
        await adapter.create('conversation_event', {
          createdAt: now,
          ...value,
        });
      }
    },

    async listEvents(conversationId: string) {
      const events = await adapter.findMany<ConversationEvent>(
        'conversation_event',
        {
          where: eq('conversationId', conversationId),
          orderBy: [{ field: 'createdAt' }, { field: 'kind' }],
        }
      );
      const agents = await namesOf(
        'agent',
        events.map(e => e.agentId)
      );
      return events.map(e => ({
        id: e.id,
        kind: e.kind,
        data: e.data,
        agentId: e.agentId,
        agentName: (e.agentId && agents.get(e.agentId)?.name) ?? null,
        createdAt: e.createdAt,
      }));
    },

    /**
     * Conversations a customer may see: their own, ones they were added to, ones
     * shared with their companies; never one an agent removed them from, nor by
     * themselves one that is locked for them.
     */
    async listCustomerConversations(
      contactId: string | null,
      companyIds: string[],
      {
        byCode = false,
        proven = null,
        addresses = [],
        contacts = contactId ? [contactId] : [],
      }: {
        /** The contact is known by a code sent to its address; see `openToCode`. */
        byCode?: boolean;
        /** The address they proved, which an invitation may name. */
        proven?: string | null;
        /** Every address they go by, proven or not: a removal of one keeps them out. */
        addresses?: string[];
        /** Every contact that is theirs: a removal of one keeps them out. */
        contacts?: string[];
      } = {}
    ) {
      if (!contactId && !proven && companyIds.length === 0) return [];
      const inRows = (where: Where) =>
        inSelect('id', 'participant', 'conversationId', where);
      const notLocked =
        contactId &&
        notInSelect(
          'id',
          'participant',
          'conversationId',
          lockedFor(contactId, proven)
        );
      return withTags(
        'conversation',
        await adapter.findMany<Row<'conversation'>>('conversation', {
          where: and(
            or(
              contactId && and(eq('contactId', contactId), notLocked),
              (contactId || proven) &&
                and(
                  or(
                    contactId &&
                      and(inRows(eq('contactId', contactId)), notLocked),
                    proven &&
                      inRows(and(ne('invitedAt', null), eq('email', proven)))
                  ),
                  byCode && openToCode
                ),
              companyIds.length > 0 &&
                and(
                  eq('sharedWithCompany', true),
                  oneOf('companyId', companyIds)
                )
            ),
            contacts.length + addresses.length > 0 &&
              notInSelect(
                'id',
                'participant',
                'conversationId',
                await keepingOut(contacts, addresses)
              )
          ),
          orderBy: [{ field: 'lastMessageAt', direction: 'desc' }],
          limit: 100,
        })
      );
    },

    /** What a contact opened and cannot read, since a merge locked it for them. */
    async listLocked(contactId: string, proven: string | null) {
      return withTags(
        'conversation',
        await adapter.findMany<Row<'conversation'>>('conversation', {
          where: inSelect(
            'id',
            'participant',
            'conversationId',
            lockedFor(contactId, proven)
          ),
          orderBy: [{ field: 'createdAt', direction: 'desc' }],
          limit: 100,
        })
      );
    },

    async listInbox(filter: InboxFilter) {
      const where = inboxWhere(filter);
      const limit = filter.limit ?? 200;
      let rows: Row<'conversation'>[] = [];
      if (filter.sort === 'sla') {
        rows = await adapter.findMany<Row<'conversation'>>('conversation', {
          where,
          orderBy: [
            { field: 'slaDueAt', direction: 'asc', nulls: 'last' },
            ...inboxOrder,
          ],
          limit,
        });
      } else if (filter.sort === 'priority') {
        // One query per priority, highest first, until the page is full.
        const ranked = [...priorities].reverse();
        const buckets: Where[] = [
          ...ranked.map(p => eq('priority', p)),
          { field: 'priority', op: 'notIn', value: ranked },
        ];
        for (const bucket of buckets) {
          if (rows.length >= limit) break;
          rows = rows.concat(
            await adapter.findMany<Row<'conversation'>>('conversation', {
              where: and(where, bucket),
              orderBy: [...inboxOrder],
              limit: limit - rows.length,
            })
          );
        }
      } else {
        rows = await adapter.findMany<Row<'conversation'>>('conversation', {
          where,
          orderBy:
            filter.status === 'scheduled'
              ? [{ field: 'heldUntil' }]
              : [...inboxOrder],
          limit,
        });
      }
      if (rows.length === 0) return [];
      const conversations = await withTags('conversation', rows);
      const contacts = new Map(
        (
          await withTags(
            'contact',
            await adapter.findMany<Row<'contact'>>('contact', {
              where: oneOf('id', [...new Set(rows.map(r => r.contactId))]),
            })
          )
        ).map(c => [c.id, c])
      );
      return conversations.flatMap(conversation => {
        const contact = contacts.get(conversation.contactId);
        return contact ? [{ conversation, contact }] : [];
      });
    },

    async countInbox(filter: InboxFilter) {
      return adapter.count('conversation', inboxWhere(filter));
    },

    /** The newest public message of each conversation that a person wrote. */
    async lastMessages(conversationIds: string[]) {
      const byConversation = new Map<string, Message>();
      if (conversationIds.length === 0) return byConversation;
      const rows = caps.lastMessages
        ? ((await caps.lastMessages(conversationIds)) as Message[])
        : (await Promise.all(conversationIds.map(id => lastWord(id)))).filter(
            (m): m is Message => m !== null
          );
      for (const row of rows) byConversation.set(row.conversationId, row);
      return byConversation;
    },

    async markViewing(agentId: string, conversationId: string) {
      await adapter.updateMany('agent', eq('id', agentId), {
        viewingId: conversationId,
        viewingAt: clock(),
      });
    },

    /** Other agents with each conversation open, keyed by conversation id. */
    async viewers(conversationIds: string[], exceptAgentId: string) {
      const byConversation = new Map<string, { id: string; name: string }[]>();
      if (conversationIds.length === 0) return byConversation;
      const rows = await adapter.findMany<Agent>('agent', {
        where: and(
          oneOf('viewingId', conversationIds),
          // Sized against the conversation view's 5-second poll; change the two together.
          gt('viewingAt', ago(15_000)),
          ne('id', exceptAgentId),
          eq('deactivatedAt', null)
        ),
      });
      const named = rows
        .map(a => ({
          id: a.id,
          name: (a.name ?? a.email ?? '') as string,
          viewingId: a.viewingId,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const { viewingId, ...agent } of named) {
        if (!viewingId) continue;
        byConversation.set(viewingId, [
          ...(byConversation.get(viewingId) ?? []),
          agent,
        ]);
      }
      return byConversation;
    },

    async recentAgents(limit: number) {
      const rows = await adapter.findMany<Agent>('agent', {
        where: and(gt('lastSeenAt', ago(30 * DAY)), eq('deactivatedAt', null)),
        orderBy: [{ field: 'lastSeenAt', direction: 'desc' }],
        limit,
      });
      return rows.map(a => ({
        name: a.name,
        email: a.email,
        avatarUrl: a.avatarUrl,
        awayUntil: a.awayUntil,
      }));
    },

    async topTags() {
      if (caps.topTags) return caps.topTags(15);
      // ponytail: counts the tags of the last 90 days in memory.
      const rows = await adapter.findMany<{ tag: string }>('conversation_tag', {
        where: inSelect(
          'conversationId',
          'conversation',
          'id',
          gt('lastMessageAt', ago(90 * DAY))
        ),
        select: ['tag'],
      });
      const uses = new Map<string, number>();
      for (const { tag } of rows) uses.set(tag, (uses.get(tag) ?? 0) + 1);
      return [...uses]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 15)
        .map(([tag]) => tag);
    },

    /** Conversations opened, resolved or rated in the last `sinceDays`; merged-away ones are left out. */
    async overview(sinceDays: number) {
      const since = ago(sinceDays * DAY);
      const conversations = await withTags(
        'conversation',
        await adapter.findMany<Row<'conversation'>>('conversation', {
          where: and(
            eq('mergedIntoId', null),
            or(
              gte('createdAt', since),
              gte('resolvedAt', since),
              gte('ratedAt', since)
            )
          ),
        })
      );
      const agents = await namesOf(
        'agent',
        conversations.map(c => c.assigneeId)
      );
      const contacts = await namesOf(
        'contact',
        conversations.map(c => c.contactId)
      );
      return conversations.map(c => {
        const agent = c.assigneeId ? agents.get(c.assigneeId) : undefined;
        const contact = contacts.get(c.contactId);
        return {
          id: c.id,
          number: c.number,
          code: c.code,
          inbox: c.inbox,
          tier: c.tier,
          priority: c.priority,
          channel: c.channel,
          status: c.status,
          assigneeId: c.assigneeId,
          agentName: agent ? (agent.name ?? agent.email) : null,
          contactName: contact ? (contact.name ?? contact.email) : null,
          tags: c.tags,
          rating: c.rating,
          ratingScore: c.ratingScore,
          ratedAt: c.ratedAt,
          createdAt: c.createdAt,
          firstRespondedAt: c.firstRespondedAt,
          respondBy: c.respondBy,
          resolveBy: c.resolveBy,
          slaPausedSeconds: c.slaPausedSeconds,
          resolvedAt: c.resolvedAt,
          reopened: false,
        };
      });
    },

    /** Ids of the given conversations that a customer reopened at least once. */
    async reopenedAmong(conversationIds: string[]) {
      const reopened = new Set<string>();
      for (const part of chunks(conversationIds)) {
        for (const e of await adapter.findMany<{ conversationId: string }>(
          'conversation_event',
          {
            where: and(eq('kind', 'reopened'), oneOf('conversationId', part)),
            select: ['conversationId'],
          }
        )) {
          reopened.add(e.conversationId);
        }
      }
      return reopened;
    },

    /** Open conversations with a deadline still to meet, for the SLA notices. */
    async slaCandidates() {
      return withTags(
        'conversation',
        await adapter.findMany<Row<'conversation'>>('conversation', {
          where: and(
            eq('status', 'open'),
            eq('mergedIntoId', null),
            ne('slaDueAt', null),
            notBlocked
          ),
        })
      );
    },

    /** Records a notice as sent, once: false when another run got there first. */
    async claimSlaNotice(
      id: string,
      target: 'respond' | 'resolve' | 'reply',
      from: SlaNotice | null,
      to: SlaNotice
    ) {
      const field = `${target}Notice`;
      return (
        (await adapter.updateMany(
          'conversation',
          and(eq('id', id), eq(field, from), eq('status', 'open')),
          { [field]: to }
        )) === 1
      );
    },

    async recordAudit(values: Insert<'audit_log'>) {
      await adapter.create('audit_log', values);
    },

    async listAudit({
      limit = 100,
      agentId,
      target,
      before,
    }: {
      limit?: number;
      agentId?: string;
      target?: string;
      /** The last entry of the page before: its time and, for entries sharing that time, its id. */
      before?: { createdAt: Date; id: string };
    } = {}) {
      const rows = await adapter.findMany<AuditEntry>('audit_log', {
        where: and(
          agentId && eq('agentId', agentId),
          target && eq('target', target),
          before &&
            or(
              lt('createdAt', before.createdAt),
              and(at('createdAt', before.createdAt), lt('id', before.id))
            ),
          // Rows written before these stopped being recorded.
          { not: oneOf('action', [...UNAUDITED]) }
        ),
        orderBy: [
          { field: 'createdAt', direction: 'desc' },
          { field: 'id', direction: 'desc' },
        ],
        limit,
      });
      const agents = await namesOf(
        'agent',
        rows.map(r => r.agentId)
      );
      const targets = new Map<
        string,
        { name: string | null; reference: string | number | null }
      >();
      for (const [resource, model] of Object.entries(AUDIT_TARGETS)) {
        const ids = [
          ...new Set(
            rows.flatMap(r =>
              r.target &&
              UUID.test(r.target) &&
              r.action.split(' ')[1]?.startsWith(`${resource}/:id`)
                ? [r.target]
                : []
            )
          ),
        ];
        for (const part of chunks(ids)) {
          for (const row of await adapter.findMany<Record<string, unknown>>(
            model,
            { where: oneOf('id', part) }
          )) {
            targets.set(String(row.id), {
              name:
                [row.title, row.name, row.subject, row.email].find(
                  (v): v is string => typeof v === 'string' && v !== ''
                ) ?? null,
              reference: (row.code ?? row.number ?? null) as
                | string
                | number
                | null,
            });
          }
        }
      }
      return rows.map(r => {
        const agent = r.agentId ? agents.get(r.agentId) : undefined;
        const found = r.target ? targets.get(r.target) : undefined;
        return {
          ...r,
          agentName: agent ? (agent.name ?? agent.email) : null,
          targetName: found?.name ?? null,
          targetReference: found?.reference ?? null,
        };
      });
    },

    /** Conversations in id order after `after`, a page at a time, for the export. */
    async pageConversations({
      after,
      since,
      limit = 100,
    }: {
      after?: string;
      since?: Date;
      limit?: number;
    } = {}) {
      return withTags(
        'conversation',
        await adapter.findMany<Row<'conversation'>>('conversation', {
          where: and(
            after && gt('id', after),
            since && gte('createdAt', since)
          ),
          orderBy: [{ field: 'id' }],
          limit,
        })
      );
    },

    // Copies `last_message_at`, not the current time: a customer message committing
    // concurrently could carry an earlier time and never read as unread.
    async markAgentSeen(id: string) {
      const row = await adapter.findOne<Row<'conversation'>>('conversation', {
        where: eq('id', id),
      });
      if (!row || (row.agentSeenAt && row.agentSeenAt >= row.lastMessageAt)) {
        return;
      }
      await adapter.updateMany(
        'conversation',
        and(eq('id', id), at('lastMessageAt', row.lastMessageAt)),
        { agentSeenAt: row.lastMessageAt }
      );
    },

    /**
     * What happened for an agent lately: assignments and mentions by
     * colleagues, customer replies on conversations assigned to them since
     * they got them, and open chats nobody has taken. Derived from events,
     * messages and conversations, newest first.
     */
    async notificationsFor(agentId: string, limit = 30) {
      const since = ago(30 * DAY);
      if (caps.notificationsFor) {
        return caps.notificationsFor(agentId, since, limit);
      }
      type Note = {
        kind: Notification['kind'];
        conversation_id: string;
        who: string | null;
        at: Date;
      };
      const notes: Note[] = [];
      // ponytail: the JSON payloads are filtered in memory over 30 days of events.
      const events = await adapter.findMany<ConversationEvent>(
        'conversation_event',
        {
          where: and(
            oneOf('kind', ['assigneeId', 'mentioned']),
            gt('createdAt', since)
          ),
        }
      );
      const agents = await namesOf(
        'agent',
        events.map(e => e.agentId)
      );
      for (const e of events) {
        const who = (e.agentId && agents.get(e.agentId)?.name) ?? null;
        const note = {
          conversation_id: e.conversationId,
          who,
          at: e.createdAt,
        };
        if (
          e.kind === 'assigneeId' &&
          e.data.to === agentId &&
          e.agentId !== agentId
        ) {
          notes.push({ kind: 'assigned', ...note });
        } else if (
          e.kind === 'mentioned' &&
          Array.isArray(e.data.agentIds) &&
          e.data.agentIds.includes(agentId)
        ) {
          notes.push({ kind: 'mentioned', ...note });
        }
      }
      const theirs = eq('assigneeId', agentId);
      const assignedSince = new Map<string, Date>();
      for (const c of await adapter.findMany<{ id: string; createdAt: Date }>(
        'conversation',
        { where: theirs, select: ['id', 'createdAt'] }
      )) {
        assignedSince.set(c.id, c.createdAt);
      }
      for (const e of await adapter.findMany<ConversationEvent>(
        'conversation_event',
        {
          where: and(
            eq('kind', 'assigneeId'),
            inSelect('conversationId', 'conversation', 'id', theirs)
          ),
        }
      )) {
        const known = assignedSince.get(e.conversationId);
        if (e.data.to === agentId && known && e.createdAt > known) {
          assignedSince.set(e.conversationId, e.createdAt);
        }
      }
      const replies = await adapter.findMany<Message>('message', {
        where: and(
          eq('authorType', 'contact'),
          eq('internal', false),
          gt('createdAt', since),
          inSelect('conversationId', 'conversation', 'id', theirs)
        ),
      });
      const contacts = await namesOf(
        'contact',
        replies.map(m => m.contactId)
      );
      for (const m of replies) {
        const from = assignedSince.get(m.conversationId);
        if (!from || m.createdAt <= from) continue;
        const contact = m.contactId ? contacts.get(m.contactId) : undefined;
        notes.push({
          kind: 'reply',
          conversation_id: m.conversationId,
          who: contact ? (contact.name ?? contact.email) : null,
          at: m.createdAt,
        });
      }
      // The assignee's, or everyone's while nobody has it; every one for a supervisor.
      const slaEvents = await adapter.findMany<ConversationEvent>(
        'conversation_event',
        {
          where: and(
            oneOf('kind', ['sla.warning', 'sla.breach']),
            gt('createdAt', since)
          ),
        }
      );
      if (slaEvents.length) {
        const me = await adapter.findOne<{ role: string }>('agent', {
          where: eq('id', agentId),
          select: ['role'],
        });
        const owners = new Map<string, string | null>();
        for (const part of chunks([
          ...new Set(slaEvents.map(e => e.conversationId)),
        ])) {
          for (const c of await adapter.findMany<{
            id: string;
            assigneeId: string | null;
          }>('conversation', {
            where: oneOf('id', part),
            select: ['id', 'assigneeId'],
          })) {
            owners.set(c.id, c.assigneeId);
          }
        }
        for (const e of slaEvents) {
          if (!owners.has(e.conversationId)) continue;
          const owner = owners.get(e.conversationId) ?? null;
          if (me?.role !== 'supervisor' && owner !== null && owner !== agentId)
            continue;
          notes.push({
            kind: e.kind === 'sla.breach' ? 'sla-breach' : 'sla-warning',
            conversation_id: e.conversationId,
            who: typeof e.data.target === 'string' ? e.data.target : null,
            at: e.createdAt,
          });
        }
      }
      // A chat is everyone's news until someone takes it or it closes.
      const chats = await adapter.findMany<{
        id: string;
        contactId: string;
        createdAt: Date;
      }>('conversation', {
        where: and(
          eq('kind', 'chat'),
          eq('assigneeId', null),
          eq('status', 'open'),
          gt('createdAt', since),
          notBlocked
        ),
        select: ['id', 'contactId', 'createdAt'],
      });
      const starters = await namesOf(
        'contact',
        chats.map(c => c.contactId)
      );
      for (const c of chats) {
        const contact = starters.get(c.contactId);
        notes.push({
          kind: 'chat',
          conversation_id: c.id,
          who: contact ? (contact.name ?? contact.email) : null,
          at: c.createdAt,
        });
      }
      notes.sort((a, b) => b.at.getTime() - a.at.getTime());
      const page = notes.slice(0, limit);
      if (page.length === 0) return [];
      const conversations = new Map(
        (
          await adapter.findMany<{
            id: string;
            number: number;
            code: string | null;
            title: string | null;
            subject: string | null;
          }>('conversation', {
            where: oneOf('id', [...new Set(page.map(n => n.conversation_id))]),
            select: ['id', 'number', 'code', 'title', 'subject'],
          })
        ).map(c => [c.id, c])
      );
      return page.flatMap(n => {
        const c = conversations.get(n.conversation_id);
        return c
          ? [
              {
                kind: n.kind,
                conversation_id: n.conversation_id,
                number: c.number,
                code: c.code,
                subject: c.title ?? c.subject,
                who: n.who,
                at: n.at.toISOString(),
              },
            ]
          : [];
      });
    },

    async notificationsSeenAt(agentId: string) {
      return store.getSetting<string>(`notifications-seen:${agentId}`);
    },

    async markNotificationsSeen(agentId: string) {
      await store.setSetting(
        `notifications-seen:${agentId}`,
        clock().toISOString()
      );
    },

    async countWaiting() {
      return adapter.count(
        'conversation',
        and(
          ne('waitingSince', null),
          ne('status', 'resolved'),
          eq('snoozedUntil', null),
          notAnswered,
          notBlocked
        )
      );
    },

    async updateConversation(id: string, patch: Partial<Conversation>) {
      const found = await patchTagged('conversation', eq('id', id), id, patch);
      return found ? get('conversation', id) : null;
    },

    /** Rates a resolved conversation once; null when it is not resolved, merged away or already rated. */
    async rateConversation(id: string, patch: Partial<Conversation>) {
      const found = await adapter.transaction(async tx => {
        const rated = await tx.updateMany(
          'conversation',
          and(
            eq('id', id),
            eq('status', 'resolved'),
            eq('mergedIntoId', null),
            eq('rating', null)
          ),
          patch
        );
        // Reopened by the rating, it must stay so when a held reply arrives.
        if (rated && patch.status) {
          await tx.updateMany(
            'conversation',
            and(eq('id', id), ne('heldUntil', null)),
            { heldStatus: patch.status, heldStatusBy: null }
          );
        }
        return rated > 0;
      });
      return found ? get('conversation', id) : null;
    },

    /**
     * Updates each conversation with the patch `plan` makes from it, locked and
     * in one transaction: all of them, or none when an id is missing or `plan` throws.
     * `plan` is synchronous so it cannot wait on the pool while holding a connection.
     */
    async updateConversations(
      ids: string[],
      plan: (conversation: Conversation) => Partial<Conversation>
    ) {
      return adapter.transaction(async tx => {
        // Locked in id order, so overlapping batches cannot deadlock each other.
        const rows = await withTags(
          'conversation',
          await tx.findMany<Row<'conversation'>>('conversation', {
            where: oneOf('id', ids),
            orderBy: [{ field: 'id' }],
            forUpdate: true,
          }),
          tx
        );
        const missing = ids.filter(id => !rows.some(r => r.id === id));
        if (missing.length > 0) return { missing, changes: [] };
        const changes = [];
        for (const before of rows) {
          const patch = plan(before);
          await patchTagged(
            'conversation',
            eq('id', before.id),
            before.id,
            patch,
            tx
          );
          changes.push({
            before,
            patch,
            updated: await get('conversation', before.id, tx),
          });
        }
        return { missing, changes };
      });
    },

    /** Changes sharing only while the thread is still with `companyId`. */
    async setSharing(id: string, companyId: string, shared: boolean) {
      return patchTagged(
        'conversation',
        and(eq('id', id), eq('companyId', companyId)),
        id,
        { sharedWithCompany: shared }
      );
    },

    /**
     * A customer message reopens a resolved thread and starts the waiting
     * clock; a public agent reply stops it. The SLA clock follows the status.
     * The message takes its staged files with it; null, with nothing written,
     * when another message took one first. With `notifyAt`, the job that mails
     * it to the customer is written along with it.
     *
     * A reply sooner than the policy's least wait, or with a `sendAt` an agent
     * chose, is held: it is stored as an internal message with a `deliverAt`,
     * and what it does to the conversation happens in `deliverHeld`.
     */
    async appendMessage(
      values: Insert<'message'>,
      fileIds: string[] = [],
      { notifyAt, sendAt }: { notifyAt?: Date; sendAt?: Date } = {}
    ): Promise<Message | null> {
      return adapter.transaction(async tx => {
        const conversation = await tx.findOne<Row<'conversation'>>(
          'conversation',
          { where: eq('id', values.conversationId), forUpdate: true }
        );
        const staged = and(
          oneOf('id', fileIds),
          eq('conversationId', values.conversationId),
          eq('messageId', null),
          eq('uploaded', false)
        );
        if (
          fileIds.length > 0 &&
          (await tx.count('attachment', staged)) !== fileIds.length
        ) {
          return null;
        }
        const reply = values.authorType === 'agent' && !values.internal;
        const { deliverAt, timeChosen } =
          reply && conversation
            ? await arrival(
                conversation,
                conversation.heldUntil ? await heldIn(conversation.id, tx) : [],
                sendAt,
                tx
              )
            : { deliverAt: null, timeChosen: null };
        const message = await tx.create<Message>('message', {
          ...values,
          ...(deliverAt && { internal: true, deliverAt, timeChosen }),
          ...((deliverAt || conversation?.heldUntil) && {
            createdAt: await afterAll(values.conversationId, tx),
          }),
        });
        if (fileIds.length > 0) {
          await tx.updateMany('attachment', staged, {
            messageId: message.id,
            uploaded: true,
          });
        }
        if (conversation && deliverAt) {
          await tx.updateMany('conversation', eq('id', conversation.id), {
            heldUntil:
              conversation.heldUntil && conversation.heldUntil < deliverAt
                ? conversation.heldUntil
                : deliverAt,
            ...heldAnswered(conversation),
          });
          return message;
        }
        const now = message.createdAt;
        // A note is not a message to the customer: it must not mark their
        // thread unread or lift it in their list.
        const patch: Partial<Row<'conversation'>> = values.internal
          ? {}
          : { lastMessageAt: now };
        if (values.authorType === 'contact') {
          patch.waitingSince = conversation?.waitingSince ?? now;
          patch.status = 'open';
          patch.snoozedUntil = null;
          patch.customerTypingUntil = null;
          if (conversation?.status === 'resolved') patch.resolvedAt = null;
          // The held reply was written before this, so it does not answer it.
          if (conversation?.heldUntil) {
            patch.heldStatus = 'open';
            patch.heldStatusBy = null;
          }
        } else if (reply) {
          patch.waitingSince = null;
          patch.remindedAt = null;
          if (conversation?.status !== 'resolved') patch.status = 'pending';
          if (!conversation?.firstRespondedAt) patch.firstRespondedAt = now;
          // Another reply still waits for the time an agent chose.
          if (conversation?.heldUntil)
            Object.assign(patch, heldAnswered(conversation));
        }
        if (conversation && (patch.status || patch.firstRespondedAt)) {
          Object.assign(
            patch,
            slaPatch(
              slaClock(conversation),
              conversation,
              {
                status: patch.status ?? conversation.status,
                firstRespondedAt: patch.firstRespondedAt ?? undefined,
                customerWrote: values.authorType === 'contact',
                agentReplied: reply,
              },
              now
            )
          );
        }
        if (Object.keys(patch).length > 0) {
          await tx.updateMany(
            'conversation',
            eq('id', values.conversationId),
            patch
          );
        }
        if (notifyAt && conversation) {
          await tx.create('job', {
            kind: 'notify-customer',
            payload: {
              messageId: message.id,
              conversationId: conversation.id,
              contactId: conversation.contactId,
            },
            runAt: notifyAt,
          });
        }
        return message;
      });
    },

    /** Conversations with a held reply whose time has come, among `ids` when given. */
    async heldDue(ids?: string[]) {
      return idsOf(
        'conversation',
        and(lte('heldUntil', clock()), ids && oneOf('id', ids))
      );
    },

    /**
     * Delivers the held replies whose time has come; with `through`, that one
     * whatever its time, and when it waits for the least wait, those before it
     * that do too. Each becomes a public message, its mail is queued, and the
     * conversation changes as a reply sent at that time would have changed it.
     * Null when there was nothing to deliver.
     */
    async deliverHeld(id: string, through?: string) {
      return adapter.transaction(async tx => {
        const row = await tx.findOne<Row<'conversation'>>('conversation', {
          where: eq('id', id),
          forUpdate: true,
        });
        if (!row?.heldUntil) return null;
        const now = clock();
        const held = await heldIn(id, tx);
        const asked = held.find(m => m.id === through);
        const going = held.filter(m =>
          through
            ? m === asked ||
              (asked &&
                !asked.timeChosen &&
                !m.timeChosen &&
                m.deliverAt <= asked.deliverAt)
            : m.deliverAt <= now
        );
        const next = held.find(m => !going.includes(m));
        const last = going.at(-1);
        if (!last) return null;
        const delivered: Message[] = [];
        for (const [i, message] of going.entries()) {
          // A millisecond apart when sent at once, so they keep their order.
          const createdAt = new Date(
            Math.min(
              message.deliverAt.getTime(),
              now.getTime() - (going.length - 1 - i)
            )
          );
          const values = {
            internal: false,
            deliverAt: null,
            timeChosen: null,
            createdAt,
          };
          await tx.updateMany('message', eq('id', message.id), values);
          await tx.create('job', {
            kind: 'notify-customer',
            payload: {
              messageId: message.id,
              conversationId: id,
              contactId: row.contactId,
            },
            runAt: new Date(now.getTime() + NOTIFY_DELAY),
          });
          delivered.push({ ...message, ...values });
        }
        const sentAt = delivered.at(-1)?.createdAt as Date;
        // What they do not answer: a wait that began after they were
        // written, or else the first message since.
        let waitingSince: Date | null = null;
        if (row.waitingSince && row.waitingSince > writtenAt(going)) {
          waitingSince = row.waitingSince;
        } else if (row.waitingSince) {
          const since = await tx.findOne<Message>('message', {
            where: and(
              eq('conversationId', id),
              eq('authorType', 'contact'),
              gt('createdAt', writtenAt(going))
            ),
            orderBy: [{ field: 'createdAt' }],
          });
          waitingSince = since?.createdAt ?? null;
        }
        const usual =
          row.status === 'resolved'
            ? 'resolved'
            : waitingSince
              ? 'open'
              : 'pending';
        const status = next ? usual : (row.heldStatus ?? usual);
        if (status === 'resolved') waitingSince = null;
        const firstRespondedAt =
          row.firstRespondedAt ?? (delivered[0]?.createdAt as Date);
        const patch: Partial<Row<'conversation'>> = {
          status,
          waitingSince,
          firstRespondedAt,
          remindedAt: null,
          lastMessageAt: latest(row.lastMessageAt, sentAt),
          resolvedAt: status === 'resolved' ? (row.resolvedAt ?? sentAt) : null,
          heldUntil: next?.deliverAt ?? null,
          ...(!next && { heldStatus: null, heldStatusBy: null }),
          ...(status !== 'pending' && { snoozedUntil: null }),
          // Read by an agent up to here, it stays read.
          ...(row.agentSeenAt &&
            row.agentSeenAt >= row.lastMessageAt && {
              agentSeenAt: latest(row.lastMessageAt, sentAt),
            }),
          ...slaPatch(
            slaClock(row),
            row,
            { status, firstRespondedAt, agentReplied: true },
            sentAt
          ),
        };
        if (waitingSince) {
          Object.assign(
            patch,
            slaPatch(
              slaClock(row),
              { ...row, ...patch },
              { status, customerWrote: true },
              waitingSince
            )
          );
        }
        await tx.updateMany('conversation', eq('id', id), patch);
        const [before, updated] = await withTags(
          'conversation',
          [row, { ...row, ...patch }],
          tx
        );
        return {
          before: before as Conversation,
          updated: updated as Conversation,
          delivered,
          /** Someone chose the status that came with the last of them. */
          chosen: !next && (row.heldStatusBy !== null || status !== usual),
          /** The agent who did; null for host code. */
          statusBy: next ? null : row.heldStatusBy,
        };
      });
    },

    /**
     * Rewrites a held reply, for its author alone, or has it sent at another
     * time. Returns when it goes out now, or why it cannot be changed.
     */
    async editHeld(
      conversationId: string,
      messageId: string,
      agentId: string,
      { body, sendAt }: { body?: string; sendAt?: Date }
    ): Promise<{ deliverAt: Date } | 'missing' | 'sent' | 'forbidden'> {
      return adapter.transaction(async tx => {
        const found = await lockHeld(conversationId, messageId, tx);
        if (typeof found === 'string') return found;
        const { row, message } = found;
        const patch: Partial<Row<'conversation'>> = {};
        let { deliverAt } = message;
        if (body !== undefined) {
          if (message.agentId !== agentId) return 'forbidden';
          // Rewritten now, it answers what the customer wrote before now.
          await tx.updateMany('message', eq('id', messageId), {
            body,
            createdAt: await afterAll(conversationId, tx),
          });
          if (row.heldStatus === 'open' && !row.heldStatusBy)
            patch.heldStatus = 'pending';
        }
        if (sendAt) {
          const others = (await heldIn(conversationId, tx)).filter(
            m => m.id !== messageId
          );
          const next = await arrival(
            row,
            others.filter(m => m.deliverAt < message.deliverAt),
            sendAt,
            tx
          );
          deliverAt = next.deliverAt ?? clock();
          await tx.updateMany('message', eq('id', messageId), {
            deliverAt,
            timeChosen: next.timeChosen,
          });
          patch.heldUntil = new Date(
            Math.min(...[...others, { deliverAt }].map(m => +m.deliverAt))
          );
        }
        if (Object.keys(patch).length > 0)
          await tx.updateMany('conversation', eq('id', conversationId), patch);
        return { deliverAt };
      });
    },

    /** When the last reply held for the least wait goes out, by conversation; none for those without one. */
    async lastWaits(conversationIds: string[]) {
      const held = await adapter.findMany<Held>('message', {
        where: and(
          oneOf('conversationId', conversationIds),
          ne('deliverAt', null),
          eq('timeChosen', null)
        ),
        orderBy: [{ field: 'deliverAt' }],
      });
      return new Map(held.map(m => [m.conversationId, m.deliverAt]));
    },

    /**
     * Deletes a held reply; the customer never learns of it. What no reply
     * left answers waits on the team again. With nobody waiting, a conversation
     * that was to be resolved with it is resolved now. Its files leave the
     * storage in a job, so a failure there is tried again.
     */
    async deleteHeld(conversationId: string, messageId: string) {
      return adapter.transaction(async tx => {
        const found = await lockHeld(conversationId, messageId, tx);
        if (typeof found === 'string') return found;
        const { row } = found;
        const files = await tx.findMany<Attachment>('attachment', {
          where: eq('messageId', messageId),
        });
        await purge('message', [messageId], tx);
        if (files.length > 0) {
          await tx.create('job', {
            kind: 'delete-files',
            payload: { keys: files.map(f => f.key) },
            runAt: clock(),
          });
        }
        const left = await heldIn(conversationId, tx);
        const last = left.at(-1);
        const unanswered =
          last &&
          row.waitingSince &&
          (await tx.count(
            'message',
            and(
              eq('conversationId', conversationId),
              eq('authorType', 'contact'),
              gt('createdAt', writtenAt(left))
            )
          )) > 0;
        const status = row.waitingSince
          ? 'open'
          : row.heldStatus === 'resolved' && row.status !== 'resolved'
            ? 'resolved'
            : null;
        const patch: Partial<Row<'conversation'>> = {
          heldUntil: left[0]?.deliverAt ?? null,
          ...(unanswered && { heldStatus: 'open', heldStatusBy: null }),
          ...(!last && {
            heldStatus: null,
            heldStatusBy: null,
            ...(status && {
              status,
              snoozedUntil: null,
              ...(status === 'resolved' && { resolvedAt: clock() }),
              ...slaPatch(slaClock(row), row, { status }, clock()),
            }),
          }),
        };
        await tx.updateMany('conversation', eq('id', conversationId), patch);
        const [before, updated] = await withTags(
          'conversation',
          [row, { ...row, ...patch }],
          tx
        );
        return {
          before: before as Conversation,
          updated: updated as Conversation,
          patch,
        };
      });
    },

    async getMessage(id: string) {
      return adapter.findOne<Message>('message', { where: eq('id', id) });
    },

    async findMessageByEmailId(emailMessageIds: string[]) {
      // A mail's References can name thousands of ids.
      for (const part of chunks(emailMessageIds)) {
        const found = await adapter.findOne<Message>('message', {
          where: oneOf('emailMessageId', part),
        });
        if (found) return found;
      }
      return null;
    },

    async listMessages(
      conversationId: string,
      { includeInternal }: { includeInternal: boolean }
    ) {
      const messages = await adapter.findMany<Message>('message', {
        where: and(
          eq('conversationId', conversationId),
          !includeInternal && eq('internal', false)
        ),
        orderBy: [{ field: 'createdAt' }],
      });
      const [agents, contacts] = await Promise.all([
        namesOf(
          'agent',
          messages.map(m => m.agentId)
        ),
        namesOf(
          'contact',
          messages.map(m => m.contactId)
        ),
      ]);
      // A held reply stands where the customer will find it.
      const shownAt = (m: Message) => (m.deliverAt ?? m.createdAt).getTime();
      messages.sort((a, b) => shownAt(a) - shownAt(b));
      return messages.map(message => ({
        message,
        agentName:
          (message.agentId && agents.get(message.agentId)?.name) ?? null,
        contactName:
          (message.authorType === 'contact' &&
            message.contactId &&
            contacts.get(message.contactId)?.name) ||
          null,
      }));
    },

    async createAttachment(values: Insert<'attachment'>) {
      return adapter.create<Attachment>('attachment', values);
    },

    /**
     * What counts against a customer's cap: every file in the conversation
     * that an agent has not sent, so started uploads count before they land.
     */
    async countCustomerAttachments(conversationId: string) {
      return adapter.count(
        'attachment',
        and(
          eq('conversationId', conversationId),
          or(
            eq('messageId', null),
            inSelect(
              'messageId',
              'message',
              'id',
              and(
                eq('conversationId', conversationId),
                ne('authorType', 'agent')
              )
            )
          )
        )
      );
    },

    async getAttachment(id: string) {
      return adapter.findOne<Attachment>('attachment', { where: eq('id', id) });
    },

    async updateAttachment(id: string, patch: Partial<Attachment>) {
      const n = await adapter.updateMany('attachment', eq('id', id), patch);
      return n > 0 ? store.getAttachment(id) : null;
    },

    async listAttachments(conversationId: string) {
      return adapter.findMany<Attachment>('attachment', {
        where: and(eq('conversationId', conversationId), eq('uploaded', true)),
        orderBy: [{ field: 'createdAt' }],
      });
    },

    async listCannedReplies() {
      return adapter.findMany<Row<'canned_reply'>>('canned_reply', {
        orderBy: [{ field: 'title' }],
      });
    },

    async createCannedReply(values: {
      title: string;
      body: string;
      locale?: string | null;
    }) {
      return adapter.create<Row<'canned_reply'>>('canned_reply', values);
    },

    /** False when no canned reply has that id. */
    async updateCannedReply(
      id: string,
      values: { title: string; body: string; locale?: string | null }
    ) {
      return (
        (await adapter.updateMany('canned_reply', eq('id', id), values)) > 0
      );
    },

    async deleteCannedReply(id: string) {
      await adapter.deleteMany('canned_reply', eq('id', id));
    },

    async listDeals(filter: { companyId?: string; contactId?: string }) {
      const deals = await adapter.findMany<Deal>('deal', {
        where: and(
          filter.companyId && eq('companyId', filter.companyId),
          filter.contactId && eq('contactId', filter.contactId)
        ),
        orderBy: [{ field: 'createdAt', direction: 'desc' }],
        limit: 500,
      });
      const companies = new Map<string, string>();
      const companyIds = [
        ...new Set(
          deals.map(d => d.companyId).filter((id): id is string => Boolean(id))
        ),
      ];
      for (const part of chunks(companyIds)) {
        for (const c of await adapter.findMany<{ id: string; name: string }>(
          'company',
          { where: oneOf('id', part), select: ['id', 'name'] }
        )) {
          companies.set(c.id, c.name);
        }
      }
      const contacts = await namesOf(
        'contact',
        deals.map(d => d.contactId)
      );
      return deals.map(deal => {
        const contact = deal.contactId
          ? contacts.get(deal.contactId)
          : undefined;
        return {
          deal,
          companyName:
            (deal.companyId && companies.get(deal.companyId)) ?? null,
          contactName: contact ? (contact.name ?? contact.email) : null,
        };
      });
    },

    async createDeal(values: Insert<'deal'>) {
      return adapter.create<Deal>('deal', values);
    },

    async updateDeal(id: string, patch: Partial<Deal>) {
      const n = await adapter.updateMany('deal', eq('id', id), patch);
      return n > 0 ? store.getDeal(id) : null;
    },

    async getDeal(id: string) {
      return adapter.findOne<Deal>('deal', { where: eq('id', id) });
    },

    async deleteDeal(id: string) {
      await adapter.transaction(tx => purge('deal', [id], tx));
    },

    async createActivity(values: Insert<'activity'>) {
      return adapter.create<Activity>('activity', values);
    },

    async listActivities(filter: {
      contactId?: string;
      companyId?: string;
      dealId?: string;
    }) {
      const conditions = [
        filter.contactId && eq('contactId', filter.contactId),
        filter.companyId && eq('companyId', filter.companyId),
        filter.dealId && eq('dealId', filter.dealId),
      ].filter((w): w is Where => Boolean(w));
      const activities = await adapter.findMany<Activity>('activity', {
        where: conditions.length > 0 ? or(...conditions) : undefined,
        orderBy: [{ field: 'occurredAt', direction: 'desc' }],
        limit: 200,
      });
      const agents = await namesOf(
        'agent',
        activities.map(a => a.agentId)
      );
      return activities.map(activity => ({
        activity,
        agentName:
          (activity.agentId && agents.get(activity.agentId)?.name) ?? null,
      }));
    },

    async enqueueJob(
      kind: string,
      payload: Record<string, unknown>,
      opts: { runAt?: Date } = {}
    ) {
      await adapter.create('job', {
        kind,
        payload,
        runAt: opts.runAt ?? clock(),
      });
    },

    /** Claims due jobs; a claim expires, so a crashed run's jobs come back. */
    async claimJobs(limit: number): Promise<Job[]> {
      const now = clock();
      const lockedUntil = new Date(now.getTime() + 2 * MINUTE);
      const claimed: Job[] = [];
      const lost: string[] = [];
      // A run that loses a job to another moves on to the next due one.
      while (claimed.length < limit) {
        const due = await adapter.findMany<Job>('job', {
          where: and(
            lte('runAt', now),
            or(eq('lockedUntil', null), lt('lockedUntil', now)),
            lost.length > 0 && { field: 'id', op: 'notIn', value: lost }
          ),
          orderBy: [{ field: 'runAt' }],
          limit: limit - claimed.length,
        });
        if (due.length === 0) break;
        for (const job of due) {
          const unchanged = and(
            eq('id', job.id),
            eq('attempts', job.attempts),
            at('lockedUntil', job.lockedUntil)
          );
          // Its last run never came back to say that it failed.
          if (job.attempts >= MAX_ATTEMPTS) {
            await adapter.updateMany('job', unchanged, {
              lockedUntil: null,
              lastError: 'Did not finish',
              runAt: NEVER,
            });
            continue;
          }
          const won = await adapter.updateMany('job', unchanged, {
            lockedUntil,
            attempts: { increment: 1 },
          });
          if (won === 1) {
            claimed.push({ ...job, lockedUntil, attempts: job.attempts + 1 });
          } else {
            lost.push(job.id);
          }
        }
      }
      return claimed;
    },

    async completeJob(id: string) {
      await adapter.deleteMany('job', eq('id', id));
    },

    async failJob(
      job: Pick<Job, 'id' | 'attempts'>,
      error: string,
      /** What is left to do, when part of the job is done. */
      payload?: Record<string, unknown>
    ) {
      const dead = job.attempts >= MAX_ATTEMPTS;
      await adapter.updateMany('job', eq('id', job.id), {
        lockedUntil: null,
        lastError: error.slice(0, 2000),
        ...(payload && { payload }),
        runAt: dead ? NEVER : new Date(Date.now() + 2 ** job.attempts * MINUTE),
      });
    },

    /** Whether `name` was hit in this hour or the one before. */
    async wasHit(name: string) {
      return (
        (await adapter.count(
          'rate_limit',
          and(eq('key', rateKey(name)), gte('windowStart', ago(2 * HOUR)))
        )) > 0
      );
    },

    /** Counts one hit; returns the total in the current hour for `key`. */
    async hitRateLimit(name: string): Promise<number> {
      const key = rateKey(name);
      const windowStart = new Date(Math.floor(Date.now() / HOUR) * HOUR);
      const window = and(eq('key', key), eq('windowStart', windowStart));
      for (;;) {
        const counted = await adapter.updateMany('rate_limit', window, {
          count: { increment: 1 },
        });
        if (counted > 0) break;
        try {
          await adapter.create('rate_limit', { key, windowStart, count: 1 });
          break;
        } catch (error) {
          // Another hit created the window first; count on top of it.
          if ((await adapter.count('rate_limit', window)) === 0) throw error;
        }
      }
      await adapter.deleteMany('rate_limit', lt('windowStart', ago(DAY)));
      const row = await adapter.findOne<Row<'rate_limit'>>('rate_limit', {
        where: window,
      });
      return row?.count ?? 0;
    },

    /**
     * Reopens due snoozes and returns them with their values before; a stale
     * time on any other status is only cleared. Concurrent runs never wake a row twice.
     * One with a held reply wakes once that is delivered.
     */
    async wakeSnoozed() {
      const due = await adapter.findMany<Row<'conversation'>>('conversation', {
        where: and(lte('snoozedUntil', clock()), eq('heldUntil', null)),
      });
      const woken: {
        row: Conversation;
        before: { status: string; snoozedUntil: Date | null };
      }[] = [];
      for (const row of due) {
        const pending = row.status === 'pending';
        const won = await adapter.updateMany(
          'conversation',
          and(
            eq('id', row.id),
            eq('status', row.status),
            eq('heldUntil', null),
            at('snoozedUntil', row.snoozedUntil)
          ),
          {
            snoozedUntil: null,
            ...(pending
              ? {
                  status: 'open',
                  ...slaPatch(slaClock(row), row, { status: 'open' }, clock()),
                }
              : {}),
          }
        );
        if (won !== 1 || !pending) continue;
        const updated = await get('conversation', row.id);
        if (updated) {
          woken.push({
            row: updated,
            before: { status: 'pending', snoozedUntil: row.snoozedUntil },
          });
        }
      }
      return woken;
    },

    /**
     * Marks due reminders as sent and returns them; concurrent runs never double-send.
     * With `cutoff`, due means waiting since then or earlier instead of `afterHours` ago.
     */
    async claimReminders(inbox: string, afterHours: number, cutoff?: Date) {
      const candidates = await adapter.findMany<Row<'conversation'>>(
        'conversation',
        {
          where: and(
            eq('inbox', inbox),
            notBlocked,
            ne('status', 'resolved'),
            eq('snoozedUntil', null),
            notAnswered,
            ne('waitingSince', null),
            cutoff
              ? lte('waitingSince', cutoff)
              : lt('waitingSince', ago(afterHours * HOUR))
          ),
        }
      );
      const claimed: Conversation[] = [];
      for (const row of candidates) {
        const waitingSince = row.waitingSince as Date;
        if (row.remindedAt && row.remindedAt >= waitingSince) continue;
        const won = await adapter.updateMany(
          'conversation',
          and(
            eq('id', row.id),
            at('waitingSince', waitingSince),
            at('remindedAt', row.remindedAt),
            // Resolved, snoozed or answered since it was read: no reminder.
            ne('status', 'resolved'),
            eq('snoozedUntil', null),
            notAnswered
          ),
          { remindedAt: clock() }
        );
        if (won !== 1) continue;
        const updated = await get('conversation', row.id);
        if (updated) claimed.push(updated);
      }
      return claimed;
    },

    /** Storage keys of everything the given conversations hold. */
    async attachmentKeys(conversationIds: string[]) {
      const keys: string[] = [];
      for (const part of chunks(conversationIds)) {
        for (const a of await adapter.findMany<{ key: string }>('attachment', {
          where: oneOf('conversationId', part),
          select: ['key'],
        })) {
          keys.push(a.key);
        }
      }
      return keys;
    },

    /** But for those with a reply that is still to be delivered or mailed. */
    async resolvedConversationIdsBefore(cutoff: Date) {
      const ids = await idsOf(
        'conversation',
        and(
          eq('status', 'resolved'),
          eq('heldUntil', null),
          lt('resolvedAt', cutoff)
        )
      );
      if (ids.length === 0) return ids;
      const mails = await adapter.findMany<Job>('job', {
        where: and(eq('kind', 'notify-customer'), lt('runAt', NEVER)),
      });
      const kept = new Set<string>();
      // By the message, as a merge takes it to another conversation.
      for (const part of chunks(mails.map(j => String(j.payload.messageId)))) {
        for (const m of await adapter.findMany<Message>('message', {
          where: oneOf('id', part),
        })) {
          kept.add(m.conversationId);
        }
      }
      return ids.filter(id => !kept.has(id));
    },

    async contactConversationIds(contactId: string) {
      return idsOf('conversation', eq('contactId', contactId));
    },

    /** The company's conversations, and those of its contacts who wrote in for no other company. */
    async companyConversationIds(companyId: string) {
      return idsOf(
        'conversation',
        or(
          eq('companyId', companyId),
          inSelect(
            'contactId',
            'contact',
            'id',
            and(
              eq('companyId', companyId),
              notInSelect(
                'id',
                'conversation',
                'contactId',
                or(ne('companyId', companyId), eq('companyId', null))
              )
            )
          )
        )
      );
    },

    async deleteConversations(ids: string[]) {
      for (const part of chunks(ids)) {
        await adapter.transaction(tx => purge('conversation', part, tx));
      }
    },

    async deleteContact(id: string) {
      await adapter.transaction(tx => purge('contact', [id], tx));
    },

    /** Contacts of the company that `deleteCompany` will drop: those without a conversation of their own. */
    async contactsLeftWithNothing(companyId: string) {
      const rows = await adapter.findMany<{ id: string }>('contact', {
        where: and(
          eq('companyId', companyId),
          notInSelect('id', 'conversation', 'contactId')
        ),
        select: ['id'],
      });
      return rows.map(r => r.id);
    },

    /** Drops a company, the given contacts, and the link from the rest. */
    async deleteCompany(id: string, contactIds: string[]) {
      await adapter.transaction(async tx => {
        for (const part of chunks(contactIds)) {
          // One may have opened a conversation since; that one stays.
          await purge(
            'contact',
            await idsOf(
              'contact',
              and(
                oneOf('id', part),
                notInSelect('id', 'conversation', 'contactId')
              ),
              tx
            ),
            tx
          );
        }
        await purge('company', [id], tx);
      });
    },

    async attachmentKeysBy(contactId: string) {
      const rows = await adapter.findMany<{ key: string }>('attachment', {
        where: inSelect(
          'messageId',
          'message',
          'id',
          eq('contactId', contactId)
        ),
        select: ['key'],
      });
      return rows.map(r => r.key);
    },

    /** Whether the contact wrote anything nobody proved was theirs. */
    async hasUnverifiedMessages(contactId: string) {
      // Written before this was recorded: proven if the contact is.
      const proven =
        (await adapter.count(
          'identity',
          and(eq('contactId', contactId), eq('verified', true))
        )) > 0;
      return (
        (await adapter.count(
          'message',
          and(
            eq('contactId', contactId),
            or(eq('verified', false), !proven && eq('verified', null))
          )
        )) > 0
      );
    },

    async deleteMessagesBy(contactId: string) {
      await adapter.transaction(async tx =>
        purge(
          'message',
          await idsOf('message', eq('contactId', contactId), tx),
          tx
        )
      );
    },

    async findDuplicateCandidates(conversation: Conversation, text: string) {
      const words = [
        ...new Set(
          text
            .toLowerCase()
            .split(/[^\p{L}\p{N}]+/u)
            .filter(w => w.length > 3)
        ),
      ].slice(0, 12);
      if (words.length === 0) return [];
      if (caps.duplicateCandidates) {
        return caps.duplicateCandidates(conversation.id, words);
      }
      // ponytail: LIKE per word, ranked by the words in the title and subject.
      const rows = await adapter.findMany<Row<'conversation'>>('conversation', {
        where: and(
          ne('id', conversation.id),
          or(
            ...words.map(word =>
              or(
                contains('title', word),
                contains('subject', word),
                inSelect(
                  'id',
                  'message',
                  'conversationId',
                  and(
                    contains('body', word),
                    eq('internal', false),
                    eq('automation', null)
                  )
                )
              )
            )
          )
        ),
        orderBy: [{ field: 'lastMessageAt', direction: 'desc' }],
        limit: 50,
      });
      const rank = (r: Row<'conversation'>) => {
        const known = `${r.title ?? ''} ${r.subject ?? ''}`.toLowerCase();
        return words.filter(w => known.includes(w)).length;
      };
      return rows
        .map(row => ({ row, rank: rank(row) }))
        .sort((a, b) => b.rank - a.rank)
        .slice(0, 5)
        .map(({ row }) => ({
          id: row.id,
          number: row.number,
          code: row.code,
          subject: row.subject,
          title: row.title,
        }));
    },
  };
  return store;
}
