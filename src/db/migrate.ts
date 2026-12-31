import { createHash } from 'node:crypto';

import { type Kysely, sql } from 'kysely';
import { type Migration, Migrator } from 'kysely/migration';

import { createBaseline } from './baseline';
import type { Family, KyselyAdapter } from './kysely';
import { postgresBaseline } from './postgres-baseline';

// biome-ignore lint/suspicious/noExplicitAny: migrations work on tables the model describes, not typed ones
type Db = Kysely<any>;

const postgres: Record<string, Migration> = {
  // Installs from before the adapters ran these through drizzle, which kept
  // `helpdesk.__migrations`: only the ones newer than its last row run.
  '0000_baseline': {
    async up(db: Db) {
      await sql`CREATE SCHEMA IF NOT EXISTS helpdesk`.execute(db);
      await sql`CREATE TABLE IF NOT EXISTS helpdesk.__migrations (
        id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`.execute(
        db
      );
      const { rows } = await sql<{ last: string | null }>`
        SELECT max(created_at)::text AS last FROM helpdesk.__migrations`.execute(
        db
      );
      const last = Number(rows[0]?.last ?? 0);
      for (const migration of postgresBaseline) {
        if (migration.when <= last) continue;
        for (const statement of migration.sql.split(
          '--> statement-breakpoint'
        )) {
          if (statement.trim()) await sql.raw(statement).execute(db);
        }
        await sql`INSERT INTO helpdesk.__migrations (hash, created_at) VALUES (${createHash(
          'sha256'
        )
          .update(migration.sql)
          .digest('hex')}, ${migration.when})`.execute(db);
      }
    },
  },
  '0001_tags_and_counter': {
    async up(db: Db) {
      for (const [owner, model] of [
        ['conversation_id', 'conversation'],
        ['contact_id', 'contact'],
        ['company_id', 'company'],
      ] as const) {
        await sql
          .raw(`CREATE TABLE helpdesk.${model}_tag (
            ${owner} uuid NOT NULL REFERENCES helpdesk.${model}(id) ON DELETE CASCADE,
            tag text NOT NULL,
            position integer NOT NULL,
            PRIMARY KEY (${owner}, tag))`)
          .execute(db);
        await sql
          .raw(
            `CREATE INDEX ${model}_tag_tag_idx ON helpdesk.${model}_tag (tag)`
          )
          .execute(db);
        await sql
          .raw(`INSERT INTO helpdesk.${model}_tag (${owner}, tag, position)
            SELECT id, tag, min(position)::int - 1
            FROM helpdesk.${model}, unnest(tags) WITH ORDINALITY AS t(tag, position)
            GROUP BY id, tag`)
          .execute(db);
        await sql
          .raw(`ALTER TABLE helpdesk.${model} DROP COLUMN tags`)
          .execute(db);
      }
      await sql`CREATE TABLE helpdesk.counter (name text PRIMARY KEY, value integer NOT NULL)`.execute(
        db
      );
      // The next reference continues where the sequence stopped.
      await sql`INSERT INTO helpdesk.counter (name, value)
        SELECT 'reference', greatest(
          (SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END FROM helpdesk.reference_seq),
          (SELECT coalesce(max(number) + 1, 1000) FROM helpdesk.conversation))`.execute(
        db
      );
    },
  },
};

// Existing conversations were all started through a form or an email, so they are tickets.
const KIND_AND_TYPING = '0002_conversation_kind_and_typing';
// Tiers and SLA clocks, the channel a conversation came in on, a score behind
// the rating, agent roles and the audit log. The channel and the first response
// are read back from the messages; deadlines start with the policy, not before.
const ENTERPRISE = '0003_tiers_sla_roles_audit';

const BIN = 'collate Latin1_General_100_BIN2';

/** Runs each statement on its own: SQL Server binds a new column only in a later batch. */
async function run(db: Db, statements: string[]) {
  for (const statement of statements) await sql.raw(statement).execute(db);
}

const enterprise: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.conversation
          ADD COLUMN tier text,
          ADD COLUMN channel text NOT NULL DEFAULT 'widget',
          ADD COLUMN rating_score integer,
          ADD COLUMN first_responded_at timestamp with time zone,
          ADD COLUMN respond_by timestamp with time zone,
          ADD COLUMN resolve_by timestamp with time zone,
          ADD COLUMN sla_due_at timestamp with time zone,
          ADD COLUMN sla_paused_at timestamp with time zone,
          ADD COLUMN sla_paused_seconds integer NOT NULL DEFAULT 0,
          ADD COLUMN respond_notice text,
          ADD COLUMN resolve_notice text`,
        `UPDATE helpdesk.conversation c SET channel = 'email'
          WHERE EXISTS (SELECT 1 FROM helpdesk.message m WHERE m.conversation_id = c.id
            AND m.email_message_id IS NOT NULL AND m.created_at = c.created_at)`,
        `UPDATE helpdesk.conversation c SET first_responded_at = (SELECT min(m.created_at)
          FROM helpdesk.message m WHERE m.conversation_id = c.id AND m.author_type = 'agent' AND NOT m.internal)`,
        'CREATE INDEX conversation_sla_due_idx ON helpdesk.conversation (sla_due_at)',
        `ALTER TABLE helpdesk.agent ADD COLUMN role text NOT NULL DEFAULT 'agent'`,
        `CREATE TABLE helpdesk.audit_log (
          id uuid PRIMARY KEY,
          agent_id uuid REFERENCES helpdesk.agent(id) ON DELETE SET NULL,
          action text NOT NULL,
          target text,
          data jsonb NOT NULL,
          created_at timestamp with time zone NOT NULL)`,
        'CREATE INDEX audit_log_created_idx ON helpdesk.audit_log (created_at)',
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk_conversation
          ADD COLUMN tier varchar(255) NULL,
          ADD COLUMN channel varchar(255) NOT NULL DEFAULT 'widget',
          ADD COLUMN rating_score int NULL,
          ADD COLUMN first_responded_at datetime(3) NULL,
          ADD COLUMN respond_by datetime(3) NULL,
          ADD COLUMN resolve_by datetime(3) NULL,
          ADD COLUMN sla_due_at datetime(3) NULL,
          ADD COLUMN sla_paused_at datetime(3) NULL,
          ADD COLUMN sla_paused_seconds int NOT NULL DEFAULT 0,
          ADD COLUMN respond_notice varchar(255) NULL,
          ADD COLUMN resolve_notice varchar(255) NULL`,
        `UPDATE helpdesk_conversation c SET channel = 'email'
          WHERE EXISTS (SELECT 1 FROM helpdesk_message m WHERE m.conversation_id = c.id
            AND m.email_message_id IS NOT NULL AND m.created_at = c.created_at)`,
        `UPDATE helpdesk_conversation c SET first_responded_at = (SELECT min(m.created_at)
          FROM helpdesk_message m WHERE m.conversation_id = c.id AND m.author_type = 'agent' AND m.internal = false)`,
        'CREATE INDEX helpdesk_conversation_sla_due_idx ON helpdesk_conversation (sla_due_at)',
        `ALTER TABLE helpdesk_agent ADD COLUMN role varchar(255) NOT NULL DEFAULT 'agent'`,
        `CREATE TABLE helpdesk_audit_log (
          id char(36) NOT NULL,
          agent_id char(36) NULL,
          action varchar(255) NOT NULL,
          target varchar(255) NULL,
          data json NOT NULL,
          created_at datetime(3) NOT NULL,
          CONSTRAINT helpdesk_audit_log_pkey PRIMARY KEY (id),
          CONSTRAINT helpdesk_audit_log_agent_id_fkey FOREIGN KEY (agent_id)
            REFERENCES helpdesk_agent(id) ON DELETE SET NULL)
          engine = InnoDB default charset = utf8mb4 collate = utf8mb4_bin`,
        'CREATE INDEX helpdesk_audit_log_created_idx ON helpdesk_audit_log (created_at)',
      ]),
  },
  sqlite: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_conversation ADD COLUMN tier text',
        `ALTER TABLE helpdesk_conversation ADD COLUMN channel text NOT NULL DEFAULT 'widget'`,
        'ALTER TABLE helpdesk_conversation ADD COLUMN rating_score integer',
        'ALTER TABLE helpdesk_conversation ADD COLUMN first_responded_at text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN respond_by text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN resolve_by text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN sla_due_at text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN sla_paused_at text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN sla_paused_seconds integer NOT NULL DEFAULT 0',
        'ALTER TABLE helpdesk_conversation ADD COLUMN respond_notice text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN resolve_notice text',
        `UPDATE helpdesk_conversation SET channel = 'email'
          WHERE EXISTS (SELECT 1 FROM helpdesk_message m WHERE m.conversation_id = helpdesk_conversation.id
            AND m.email_message_id IS NOT NULL AND m.created_at = helpdesk_conversation.created_at)`,
        `UPDATE helpdesk_conversation SET first_responded_at = (SELECT min(m.created_at)
          FROM helpdesk_message m WHERE m.conversation_id = helpdesk_conversation.id
            AND m.author_type = 'agent' AND m.internal = 0)`,
        'CREATE INDEX helpdesk_conversation_sla_due_idx ON helpdesk_conversation (sla_due_at)',
        `ALTER TABLE helpdesk_agent ADD COLUMN role text NOT NULL DEFAULT 'agent'`,
        `CREATE TABLE helpdesk_audit_log (
          id text NOT NULL,
          agent_id text NULL,
          action text NOT NULL,
          target text NULL,
          data text NOT NULL,
          created_at text NOT NULL,
          CONSTRAINT helpdesk_audit_log_pkey PRIMARY KEY (id),
          CONSTRAINT helpdesk_audit_log_agent_id_fkey FOREIGN KEY (agent_id)
            REFERENCES helpdesk_agent(id) ON DELETE SET NULL)`,
        'CREATE INDEX helpdesk_audit_log_created_idx ON helpdesk_audit_log (created_at)',
      ]),
  },
  mssql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.conversation ADD
          tier nvarchar(255) ${BIN} NULL,
          channel nvarchar(255) ${BIN} NOT NULL CONSTRAINT conversation_channel_default DEFAULT 'widget',
          rating_score int NULL,
          first_responded_at datetime2(3) NULL,
          respond_by datetime2(3) NULL,
          resolve_by datetime2(3) NULL,
          sla_due_at datetime2(3) NULL,
          sla_paused_at datetime2(3) NULL,
          sla_paused_seconds int NOT NULL CONSTRAINT conversation_sla_paused_seconds_default DEFAULT 0,
          respond_notice nvarchar(255) ${BIN} NULL,
          resolve_notice nvarchar(255) ${BIN} NULL`,
        `UPDATE c SET channel = 'email' FROM helpdesk.conversation c
          WHERE EXISTS (SELECT 1 FROM helpdesk.message m WHERE m.conversation_id = c.id
            AND m.email_message_id IS NOT NULL AND m.created_at = c.created_at)`,
        `UPDATE c SET first_responded_at = (SELECT min(m.created_at)
          FROM helpdesk.message m WHERE m.conversation_id = c.id AND m.author_type = 'agent' AND m.internal = 0)
          FROM helpdesk.conversation c`,
        'CREATE INDEX conversation_sla_due_idx ON helpdesk.conversation (sla_due_at)',
        `ALTER TABLE helpdesk.agent ADD role nvarchar(255) ${BIN} NOT NULL CONSTRAINT agent_role_default DEFAULT 'agent'`,
        `CREATE TABLE helpdesk.audit_log (
          id nvarchar(36) ${BIN} NOT NULL,
          agent_id nvarchar(36) ${BIN} NULL,
          action nvarchar(255) ${BIN} NOT NULL,
          target nvarchar(255) ${BIN} NULL,
          data nvarchar(max) NOT NULL,
          created_at datetime2(3) NOT NULL,
          CONSTRAINT helpdesk_audit_log_pkey PRIMARY KEY (id),
          CONSTRAINT helpdesk_audit_log_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES helpdesk.agent(id))`,
        'CREATE INDEX helpdesk_audit_log_created_idx ON helpdesk.audit_log (created_at)',
      ]),
  },
};

// Each later customer message starts a reply clock of its own, which the first
// public agent reply after it stops.
const REPLY_TARGET = '0004_reply_target';

const replyTarget: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.conversation
          ADD COLUMN reply_since timestamp with time zone,
          ADD COLUMN reply_by timestamp with time zone,
          ADD COLUMN reply_notice text`,
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk_conversation
          ADD COLUMN reply_since datetime(3) NULL,
          ADD COLUMN reply_by datetime(3) NULL,
          ADD COLUMN reply_notice varchar(255) NULL`,
      ]),
  },
  sqlite: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_conversation ADD COLUMN reply_since text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN reply_by text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN reply_notice text',
      ]),
  },
  mssql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.conversation ADD
          reply_since datetime2(3) NULL,
          reply_by datetime2(3) NULL,
          reply_notice nvarchar(255) ${BIN} NULL`,
      ]),
  },
};

const CUSTOMER_TYPING = '0005_customer_typing';

const customerTyping: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk.conversation ADD COLUMN customer_typing_until timestamp with time zone',
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_conversation ADD COLUMN customer_typing_until datetime(3) NULL',
      ]),
  },
  sqlite: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_conversation ADD COLUMN customer_typing_until text',
      ]),
  },
  mssql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk.conversation ADD customer_typing_until datetime2(3) NULL',
      ]),
  },
};

// Random references, kept as text; a conversation from before has none and
// goes on showing its number.
const REFERENCE_CODE = '0006_reference_code';

const referenceCode: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk.conversation ADD COLUMN code text',
        'CREATE UNIQUE INDEX conversation_code_key ON helpdesk.conversation (code)',
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        // One statement: MySQL commits each on its own, and half of this could not run again.
        `ALTER TABLE helpdesk_conversation
          ADD COLUMN code varchar(255) NULL,
          ADD UNIQUE INDEX helpdesk_conversation_code_key (code)`,
      ]),
  },
  sqlite: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_conversation ADD COLUMN code text',
        'CREATE UNIQUE INDEX helpdesk_conversation_code_key ON helpdesk_conversation (code)',
      ]),
  },
  mssql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.conversation ADD code nvarchar(255) ${BIN} NULL`,
        // SQL Server lets a unique index hold one NULL only.
        'CREATE UNIQUE INDEX helpdesk_conversation_code_key ON helpdesk.conversation (code) WHERE code IS NOT NULL',
      ]),
  },
};

// Deleting a conversation or a message looks for the rows that point at it.
const REFERRER_INDEXES = '0007_referrer_indexes';

const referrerIndexes: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        'CREATE INDEX conversation_merged_into_idx ON helpdesk.conversation (merged_into_id)',
        'CREATE INDEX attachment_message_idx ON helpdesk.attachment (message_id)',
      ]),
  },
  // InnoDB indexes every foreign key by itself.
  mysql: { up: async () => {} },
  sqlite: {
    up: db =>
      run(db, [
        'CREATE INDEX helpdesk_conversation_merged_into_idx ON helpdesk_conversation (merged_into_id)',
        'CREATE INDEX helpdesk_attachment_message_idx ON helpdesk_attachment (message_id)',
      ]),
  },
  mssql: {
    up: db =>
      run(db, [
        'CREATE INDEX helpdesk_conversation_merged_into_idx ON helpdesk.conversation (merged_into_id)',
        'CREATE INDEX helpdesk_attachment_message_idx ON helpdesk.attachment (message_id)',
      ]),
  },
};

// Who an agent let into a conversation, and the address a merge locked it for.
const PARTICIPANT_LOCK = '0008_participant_lock';

const participantLock: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.participant
          ADD COLUMN invited_at timestamp with time zone,
          ADD COLUMN email text`,
        'CREATE INDEX participant_email_idx ON helpdesk.participant (email)',
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk_participant
          ADD COLUMN invited_at datetime(3) NULL,
          ADD COLUMN email varchar(255) NULL,
          ADD INDEX helpdesk_participant_email_idx (email)`,
      ]),
  },
  sqlite: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_participant ADD COLUMN invited_at text',
        'ALTER TABLE helpdesk_participant ADD COLUMN email text',
        'CREATE INDEX helpdesk_participant_email_idx ON helpdesk_participant (email)',
      ]),
  },
  mssql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.participant ADD
          invited_at datetime2(3) NULL,
          email nvarchar(255) ${BIN} NULL`,
        'CREATE INDEX helpdesk_participant_email_idx ON helpdesk.participant (email)',
      ]),
  },
};

// What a merge before `email` was there opened to a visitor who only typed an
// address closes, as a merge leaves it now: see `isLocked` in the store.
const MERGE_LOCKS = '0009_merge_locks';

const mergeLocks = (family: Family): Migration => {
  const schema = family === 'postgres' || family === 'mssql';
  const table = (name: string) =>
    schema ? `helpdesk.${name}` : `helpdesk_${name}`;
  const yes = family === 'postgres' ? 'true' : '1';
  // A reserved word on SQL Server.
  const identity =
    family === 'mssql' ? 'helpdesk.[identity]' : table('identity');
  // Retention may have deleted what was merged in; the event stays.
  const joined = `(
      SELECT merged_into_id FROM ${table('conversation')}
      WHERE merged_into_id IS NOT NULL
    )`;
  const recorded = `(
      SELECT conversation_id FROM ${table('conversation_event')}
      WHERE kind = 'merged.from'
    )`;
  const typed = (column: string) => `${column} IN (
      SELECT contact_id FROM ${identity} WHERE channel = 'visitor'
    ) AND ${column} NOT IN (
      SELECT contact_id FROM ${identity}
      WHERE channel = 'host' OR verified = ${yes}
    )`;
  return {
    up: db =>
      run(db, [
        `UPDATE ${table('participant')} SET email = (
          SELECT coalesce(lower(k.email), '') FROM ${table('contact')} k
          WHERE k.id = contact_id
        )
        WHERE invited_at IS NULL AND email IS NULL
          AND (conversation_id IN ${joined} OR conversation_id IN ${recorded})
          AND ${typed('contact_id')}`,
        // Whom an agent added keeps their access, for the address they have
        // now: the next merge then notices when they go by another.
        `UPDATE ${table('participant')} SET
          invited_at = (
            SELECT k.created_at FROM ${table('contact')} k WHERE k.id = contact_id
          ),
          email = (
            SELECT coalesce(lower(k.email), '') FROM ${table('contact')} k
            WHERE k.id = contact_id
          )
        WHERE invited_at IS NULL AND email IS NULL AND ${typed('contact_id')}`,
        // Their own, once someone else's was merged into it, or into one that
        // was. Of a deleted one nobody can tell, so somebody else on it counts.
        `INSERT INTO ${table('participant')} (conversation_id, contact_id, email)
        SELECT c.id, c.contact_id, coalesce(lower(k.email), '')
        FROM ${table('conversation')} c
        JOIN ${table('contact')} k ON k.id = c.contact_id
        WHERE ${typed('c.contact_id')}
          AND NOT EXISTS (
            SELECT 1 FROM ${table('participant')} p
            WHERE p.conversation_id = c.id AND p.contact_id = c.contact_id
          )
          AND (EXISTS (
            SELECT 1 FROM ${table('conversation')} s
            WHERE s.merged_into_id = c.id AND (
              s.contact_id <> c.contact_id OR (
                (s.id IN ${joined} OR s.id IN ${recorded}) AND EXISTS (
                  SELECT 1 FROM ${table('participant')} o
                  WHERE o.conversation_id = s.id AND o.contact_id <> c.contact_id
                )
              )
            )
          ) OR ((
            SELECT count(*) FROM ${table('conversation_event')} e
            WHERE e.conversation_id = c.id AND e.kind = 'merged.from'
          ) > (
            SELECT count(*) FROM ${table('conversation')} g
            WHERE g.merged_into_id = c.id
          ) AND EXISTS (
            SELECT 1 FROM ${table('participant')} w
            WHERE w.conversation_id = c.id AND w.contact_id <> c.contact_id
          )))`,
      ]),
  };
};

// Once more: the version before `MERGE_LOCKS` may have kept merging after it
// ran, until the deployment was over.
const MERGE_LOCKS_AGAIN = '0010_merge_locks_again';

// Replies held back until a tier's minimum response time has passed: when each goes out.
const HELD_REPLY = '0011_held_reply';

const heldReply: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk.message ADD COLUMN deliver_at timestamp with time zone',
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_message ADD COLUMN deliver_at datetime(3) NULL',
      ]),
  },
  sqlite: {
    up: db =>
      run(db, ['ALTER TABLE helpdesk_message ADD COLUMN deliver_at text']),
  },
  mssql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk.message ADD deliver_at datetime2(3) NULL',
      ]),
  },
};

// What a conversation waits for while a reply is held, and the status that comes with it.
const HELD_UNTIL = '0012_held_until';

const heldUntil: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.conversation
          ADD COLUMN held_until timestamp with time zone,
          ADD COLUMN held_status text,
          ADD COLUMN held_status_by uuid`,
        'CREATE INDEX conversation_held_until_idx ON helpdesk.conversation (held_until)',
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk_conversation
          ADD COLUMN held_until datetime(3) NULL,
          ADD COLUMN held_status varchar(255) NULL,
          ADD COLUMN held_status_by char(36) NULL,
          ADD INDEX helpdesk_conversation_held_until_idx (held_until)`,
      ]),
  },
  sqlite: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_conversation ADD COLUMN held_until text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN held_status text',
        'ALTER TABLE helpdesk_conversation ADD COLUMN held_status_by text',
        'CREATE INDEX helpdesk_conversation_held_until_idx ON helpdesk_conversation (held_until)',
      ]),
  },
  mssql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.conversation ADD
          held_until datetime2(3) NULL,
          held_status nvarchar(255) ${BIN} NULL,
          held_status_by nvarchar(36) ${BIN} NULL`,
        'CREATE INDEX helpdesk_conversation_held_until_idx ON helpdesk.conversation (held_until)',
      ]),
  },
};

// Whom an agent took out of a conversation.
const PARTICIPANT_REMOVED = '0013_participant_removed';

const participantRemoved: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk.participant ADD COLUMN removed_at timestamp with time zone',
      ]),
  },
  mysql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_participant ADD COLUMN removed_at datetime(3) NULL',
      ]),
  },
  sqlite: {
    up: db =>
      run(db, ['ALTER TABLE helpdesk_participant ADD COLUMN removed_at text']),
  },
  mssql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk.participant ADD removed_at datetime2(3) NULL',
      ]),
  },
};

// Which rule sent a message nobody typed.
const AUTOMATION = '0014_automation';

const automation: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, ['ALTER TABLE helpdesk.message ADD COLUMN automation text']),
  },
  mysql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_message ADD COLUMN automation varchar(255) NULL',
      ]),
  },
  sqlite: {
    up: db =>
      run(db, ['ALTER TABLE helpdesk_message ADD COLUMN automation text']),
  },
  mssql: {
    up: db =>
      run(db, [
        `ALTER TABLE helpdesk.message ADD automation nvarchar(255) ${BIN} NULL`,
      ]),
  },
};

// Held replies an agent chose the time of, which hold back no other.
const TIME_CHOSEN = '0015_time_chosen';

const timeChosen: Record<Family, Migration> = {
  postgres: {
    up: db =>
      run(db, ['ALTER TABLE helpdesk.message ADD COLUMN time_chosen boolean']),
  },
  mysql: {
    up: db =>
      run(db, [
        'ALTER TABLE helpdesk_message ADD COLUMN time_chosen boolean NULL',
      ]),
  },
  sqlite: {
    up: db =>
      run(db, ['ALTER TABLE helpdesk_message ADD COLUMN time_chosen integer']),
  },
  mssql: {
    up: db =>
      run(db, ['ALTER TABLE helpdesk.message ADD time_chosen bit NULL']),
  },
};

export const migrations: Record<Family, Record<string, Migration>> = {
  postgres: {
    ...postgres,
    [KIND_AND_TYPING]: {
      async up(db: Db) {
        await sql`ALTER TABLE helpdesk.conversation
          ADD COLUMN kind text NOT NULL DEFAULT 'ticket',
          ADD COLUMN agent_typing_until timestamp with time zone`.execute(db);
      },
    },
    [ENTERPRISE]: enterprise.postgres,
    [REPLY_TARGET]: replyTarget.postgres,
    [CUSTOMER_TYPING]: customerTyping.postgres,
    [REFERENCE_CODE]: referenceCode.postgres,
    [REFERRER_INDEXES]: referrerIndexes.postgres,
    [PARTICIPANT_LOCK]: participantLock.postgres,
    [MERGE_LOCKS]: mergeLocks('postgres'),
    [MERGE_LOCKS_AGAIN]: mergeLocks('postgres'),
    [HELD_REPLY]: heldReply.postgres,
    [HELD_UNTIL]: heldUntil.postgres,
    [PARTICIPANT_REMOVED]: participantRemoved.postgres,
    [AUTOMATION]: automation.postgres,
    [TIME_CHOSEN]: timeChosen.postgres,
  },
  mysql: {
    '0000_baseline': { up: (db: Db) => createBaseline(db, 'mysql') },
    [KIND_AND_TYPING]: {
      async up(db: Db) {
        await sql`ALTER TABLE helpdesk_conversation
          ADD COLUMN kind varchar(255) NOT NULL DEFAULT 'ticket',
          ADD COLUMN agent_typing_until datetime(3) NULL`.execute(db);
      },
    },
    [ENTERPRISE]: enterprise.mysql,
    [REPLY_TARGET]: replyTarget.mysql,
    [CUSTOMER_TYPING]: customerTyping.mysql,
    [REFERENCE_CODE]: referenceCode.mysql,
    [REFERRER_INDEXES]: referrerIndexes.mysql,
    [PARTICIPANT_LOCK]: participantLock.mysql,
    [MERGE_LOCKS]: mergeLocks('mysql'),
    [MERGE_LOCKS_AGAIN]: mergeLocks('mysql'),
    [HELD_REPLY]: heldReply.mysql,
    [HELD_UNTIL]: heldUntil.mysql,
    [PARTICIPANT_REMOVED]: participantRemoved.mysql,
    [AUTOMATION]: automation.mysql,
    [TIME_CHOSEN]: timeChosen.mysql,
  },
  sqlite: {
    '0000_baseline': { up: (db: Db) => createBaseline(db, 'sqlite') },
    [KIND_AND_TYPING]: {
      async up(db: Db) {
        await sql`ALTER TABLE helpdesk_conversation ADD COLUMN kind text NOT NULL DEFAULT 'ticket'`.execute(
          db
        );
        await sql`ALTER TABLE helpdesk_conversation ADD COLUMN agent_typing_until text`.execute(
          db
        );
      },
    },
    [ENTERPRISE]: enterprise.sqlite,
    [REPLY_TARGET]: replyTarget.sqlite,
    [CUSTOMER_TYPING]: customerTyping.sqlite,
    [REFERENCE_CODE]: referenceCode.sqlite,
    [REFERRER_INDEXES]: referrerIndexes.sqlite,
    [PARTICIPANT_LOCK]: participantLock.sqlite,
    [MERGE_LOCKS]: mergeLocks('sqlite'),
    [MERGE_LOCKS_AGAIN]: mergeLocks('sqlite'),
    [HELD_REPLY]: heldReply.sqlite,
    [HELD_UNTIL]: heldUntil.sqlite,
    [PARTICIPANT_REMOVED]: participantRemoved.sqlite,
    [AUTOMATION]: automation.sqlite,
    [TIME_CHOSEN]: timeChosen.sqlite,
  },
  mssql: {
    '0000_baseline': { up: (db: Db) => createBaseline(db, 'mssql') },
    [KIND_AND_TYPING]: {
      async up(db: Db) {
        await sql`ALTER TABLE helpdesk.conversation ADD
          kind nvarchar(255) collate Latin1_General_100_BIN2 NOT NULL
            CONSTRAINT conversation_kind_default DEFAULT 'ticket',
          agent_typing_until datetime2(3) NULL`.execute(db);
      },
    },
    [ENTERPRISE]: enterprise.mssql,
    [REPLY_TARGET]: replyTarget.mssql,
    [CUSTOMER_TYPING]: customerTyping.mssql,
    [REFERENCE_CODE]: referenceCode.mssql,
    [REFERRER_INDEXES]: referrerIndexes.mssql,
    [PARTICIPANT_LOCK]: participantLock.mssql,
    [MERGE_LOCKS]: mergeLocks('mssql'),
    [MERGE_LOCKS_AGAIN]: mergeLocks('mssql'),
    [HELD_REPLY]: heldReply.mssql,
    [HELD_UNTIL]: heldUntil.mssql,
    [PARTICIPANT_REMOVED]: participantRemoved.mssql,
    [AUTOMATION]: automation.mssql,
    [TIME_CHOSEN]: timeChosen.mssql,
  },
};

/** Brings the database up to date. Safe to run on every deploy and from several processes at once. */
export async function migrate(adapter: KyselyAdapter) {
  const { family } = adapter;
  const schema = family === 'postgres' || family === 'mssql';
  const migrator = new Migrator({
    db: adapter.kysely,
    provider: { getMigrations: async () => migrations[family] },
    ...(schema
      ? {
          migrationTableSchema: 'helpdesk',
          migrationTableName: 'migration',
          migrationLockTableName: 'migration_lock',
        }
      : {
          migrationTableName: 'helpdesk_migration',
          migrationLockTableName: 'helpdesk_migration_lock',
        }),
  });
  const { error, results } = await migrator.migrateToLatest();
  const failed = results?.find(r => r.status === 'Error');
  if (error) {
    throw failed
      ? new Error(`helpdesk: migration ${failed.migrationName} failed`, {
          cause: error,
        })
      : error;
  }
  return (results ?? []).map(r => r.migrationName);
}
