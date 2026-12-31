# Better Helpdesk: the words

Several everyday words have one fixed meaning in this code. The first entry
matters most for anyone reading this file.

## Agent

A **support team member**: a host user whose identity came back with
`isAgent: true`. Their first request writes an `agent` row keyed by the
host's user id. Agents use the agent UI (`HelpdeskAdmin`, "the admin"),
answer conversations and own deals. The identity may carry a **role**:
`agent` (the default), `supervisor` (also gets SLA notices and, once one
exists, alone changes settings and the team) or `viewer` (reads, changes
nothing). The **audit log** (`audit_log`) records every agent request that
changed something: who, the route, the id and the field names, never the
values. **An agent is never an AI.** AI is the
optional `ai` adapter, and what it produces is a **suggestion**
(`aiSuggestion`: a triage of type, priority, title and likely duplicates that
an agent accepts or dismisses) or a **draft** reply an agent may send. In
prose about this repository, the software doing the coding is "an assistant"
or "a coding agent", never "an agent".

## Host, identity, visitor, customer

- The **host** is the Next.js app the package is mounted in. It owns users,
  sessions and organisations. `identify(request)` turns a host request into
  an `Identity`: a `user`, the `orgs` they belong to, and `isAgent`. From
  another origin the host signs an **identity token** (HS256 JWT) instead;
  a token never grants the agent UI.
- An **identity** row is one way we know a person: a `channel` (`host`,
  `email`, `visitor`, `github`), the id in that channel, and whether it is
  `verified`. A contact can have several.
- A **visitor** is an anonymous widget user, known only through a `visitor`
  identity. A **customer** is anyone on the widget side, signed in or not.
- A visitor **confirms** their address by entering a **code** sent to it, on
  an inbox with `verifyEmail`. The `visitor` identity is then `verified`:
  this browser proved the contact's address. It signs nobody in and never
  opens a conversation of a contact with a `host` identity.

## Contact, company, participant

- A **contact** is a person. A **company** is an organisation, mapped to a
  host org by `externalOrgId`. Both carry a `leadStage`, `tags` and `custom`
  field values; this is the CRM.
- A **participant** is a contact on a conversation. A conversation belongs
  to its contact; `sharedWithCompany` lets other contacts of the same
  company see and join it.
- A **person** on a conversation is its own contact or a participant, with
  every contact there that goes by the same address counted as one
  (`listPeople`, `groupPeople`). A visitor who only typed an address, and an
  account whose address the host never verified, stand alone.
- An agent **invites** a person (`invitedAt`) by contact or by address. That
  lets whoever proves the address read along; the address alone proves
  nothing. The **invitation** is the `customer-added` email, and the signed
  link in it that asks for a code.
- An agent **removes** a person (`removedAt`), the conversation's own contact
  included. A removal comes before every way in and holds for the address;
  only adding the person back lifts it.
- A merge leaves the conversation **locked** for a visitor who only typed an
  address and could read one side alone, and for an unverified account that
  claims the address of someone on the other side (`isLocked`): a participant
  row with an `email` and neither `invitedAt` nor `removedAt`. It opens once
  they prove that address, whatever they go by since, or when an agent gives
  them access.

## Conversation

The unit of support work. The README calls the feature ticketing; the code
says **conversation**. Each has:

- A **reference**, `PREFIX-number` such as `ACME-1042`, from
  `referencePrefix` and a sequence that starts at 1000. Customers and emails
  go by it. With `referenceFormat` set, a new conversation gets a random
  **code** instead, `ACME-321T-345S`, kept as text; `number` still counts up
  behind it but is not its reference, and never shown to customers.
- An **inbox**, a key of `config.inboxes` (`support`, `sales`). The inbox
  config decides whether anonymous visitors may write (`public`) and from
  which origins, the reminder delay, and the widget's title and reply
  promise. "Inbox" also names the agent UI screen that lists conversations.
- A **type** (`question`, `bug`, `feature`, `lead` by default; hosts add
  their own), a **status** and a **priority** (`low`, `normal`, `high`,
  `urgent` by default; `config.priorities` replaces the list, lowest first,
  and the two highest are the ones shown in colour and behind the inbox's
  "High & urgent" switch). The statuses read from the customer's side: `open` is "with
  our team", `pending` is "awaiting your reply", `resolved` is done.
- A **subject**, what the customer called it and the only name they ever
  see, and a **title**, the team's name from triage or a rename, which
  agents see first.
- A **kind**: a **chat** is a message the customer wrote, a **ticket** a
  form with a type and a subject, or an email. Only the widget shows it;
  every conversation is worked the same way.
- A **channel**: where it came in. `widget`, `email`, `agent` for one the
  team opened (`POST agent/conversations`, `openConversation`), `api` for
  one host code opened through `createConversation`.
- A **tier**, a free word from `tiers` (`gold`, `platinum`): set by
  `resolveTier` when the conversation opens, or by an agent. It picks the
  SLA policy, and is the one thing besides priority the policy keys on.
- **Typing**: `agentTypingUntil` is set while an agent writes a reply, and
  the customer sees them typing until it passes or the reply lands.
  `customerTypingUntil` is the same for the customer writing in the widget,
  shown to the agents.
- **Tags**, free text the team adds, lower-cased and unique per
  conversation; the inbox filters by one.
- **Messages** by a `contact`, an `agent` or the `system`. An **internal**
  message is a note only agents see. **Attachments** go to the storage
  adapter; the package stores keys and metadata.
- A **held** reply: an agent's reply that reaches the customer later. Either
  the agent chose the time (`timeChosen`), or it waits for the customer's
  **minimum response time** (`minResponseMinutes` of the SLA policy, counted
  from `waitingSince`), which a chosen time never undercuts. Replies held for
  the minimum keep their order; a chosen time holds back no other reply. It
  is stored `internal` with a `deliverAt`, so whatever keeps notes from a
  customer keeps it from them too. The interface calls it **scheduled**.
  **Delivery** makes it a public message with the time it arrived, by
  `runJobs` or by the first request that reads the conversation. Until then
  the row's `status` is what the customer sees and `heldStatus` what the
  agents go by.
- An **automated** message: a text from `automatedMessages` in the config,
  written by the `system` with the rule's id in `automation`. After a
  customer's message it changes nothing on the conversation: it is no reply,
  so status, wait and clocks stay. Beside the launcher it is a **prompt**,
  which is stored only once it is answered, as the conversation's first
  message; its `token` proves the server offered that text to that person.
- **Waiting**: `waitingSince` is set while the last word is the customer's.
  Once it is older than the inbox's `reminderAfterHours`, an
  `agent-reminder` email goes to the agents, once (`remindedAt`). An inbox
  with **hours** (business hours, weekly spans in its time zone) counts only
  open hours, for the reminder and the inbox's waiting colours, and the
  widget and receipt say when it opens again while it is closed.
  `customerSeenAt` records what the customer has read, so a `notify-customer`
  job can skip emailing a reply they already saw. `agentSeenAt` is the
  team's side: a waiting conversation is **unread** in the inbox until any
  agent opens it after the customer's last message.
- **Snoozed**: a `pending` conversation with a `snoozedUntil`. It gets no
  reminder and leaves the waiting count until `runJobs` wakes it back to
  `open` at that time, or a customer message wakes it sooner.
- **Context**: what the widget captured when the report was made (URL,
  viewport, locale, recent errors, referrer, UTM), plus whatever the host
  adds through `resolveContext`.

## Service level (SLA)

The `sla` config is the policy: per tier (or `default`), per priority, a
**response target** (`respond`, hours to the first public agent reply) and
a **resolution target** (`resolve`, hours to resolution), each counted in
its own hours, the policy's, the inbox's, or every hour (`'always'`).
`slaClockFor(config)` in `src/sla.ts` turns a conversation's inbox, tier and
priority into its `SlaClock`; the store gets it at creation, so every
status write keeps the clock right without the service's help.

- `respondBy` and `resolveBy` are the **deadlines**; `slaDueAt` is the one
  nearest while the clock runs, and the inbox sorts by it.
- The **clock** runs while the status is `open`. `slaPausedAt` is set on
  `pending` and `resolved`; on resume, `slaPausedSeconds` grows by the
  paused time in the target's hours and `resolveBy` moves by it. A snooze
  does not pause it. `firstRespondedAt` stops the response clock.
- A **notice** is the jobs run's `sla.warning` (at `warnAt` of a target)
  or `sla.breach` (past it), once per target, claimed on the row
  (`respondNotice`, `resolveNotice`), recorded as a timeline row, an
  `agent-sla` email to the assignee or team plus supervisors, and an event.
- A new tier or priority **retargets**: both deadlines are set afresh from
  `createdAt`, and a notice whose target moved into the future is forgotten.

## Deal and activity

A **deal** is a company's: it moves through `dealStages`, has a value in a
currency and an owning agent, and losing the person leaves it without a
contact. An **activity** is a note, call, meeting or event logged against a
contact, company or deal. Lead stage is on the person or company, deal stage
is on the deal; they are different ladders.

## Email

- **Outbound** goes through the host's `email.send` adapter as one of eight
  `HelpdeskEmail` kinds: `customer-reply`, `customer-receipt` (the
  acknowledgement a visitor gets when the inbox has `receipt`),
  `customer-code` (the code that confirms a visitor's address),
  `customer-added` (to someone an agent added to a conversation, when the
  inbox has a `widgetUrl`), `agent-new`, `agent-reminder`, `agent-mention`
  (to a teammate picked with `@` in an internal note) and `agent-sla` (a
  warning or breach notice).
- **Inbound** arrives when a **relay** (any forwarder; `relays/` has a
  Cloudflare Email Worker) POSTs the raw message to `{basePath}/inbound/`
  with `inboundWebhookSecret`. `src/inbound/` parses it and checks DKIM;
  `verified` means the From domain signed it. A reply finds its
  conversation by the message ids in `In-Reply-To` and `References`, or by
  the plus-addressed reference (`support+ACME-1042@…`) that
  `replyToAddress` put into the Reply-To.

## Jobs and retention

A **job** is queued work in the `job` table, run by a handler keyed on its
`kind`. `helpdesk.runJobs()` on the host's schedule, or
`POST {basePath}/jobs` with `jobsSecret`, first delivers due held replies,
then wakes due snoozes, then sends due reminders, then SLA notices, then
works through due jobs within a time budget, then applies **retention**
(resolved conversations are deleted `retentionDays` after resolution).

## Widget and admin

Two UIs over one API client (`src/ui/api.ts`):

- The **widget** is `<helpdesk-widget>`, a launcher and panel in a shadow
  root; `HelpdeskWidget` wraps it for React and `widget.js` is the
  standalone build. It talks to the `widget/*` routes, cross-origin when the
  inbox lists the origin in `allowedOrigins`.
- The **admin** is `HelpdeskAdmin`, the agent UI, which the host renders
  under its own `basePath` and which talks to `agent/*`. `adminUrl` is its
  absolute URL: agent emails link to it, and its origin is the one
  mutations must come from. A mismatch between `adminUrl` and the origin in
  the browser turns every reply into a 403.

## Canned reply, settings

A **canned reply** is a saved answer agents insert. **Settings** are the few
values agents change in the admin, one JSON value per key in the `setting`
table. Two of them are the team's words in the widget: the **notice** before
anyone writes (not the SLA's notice), and the **confirmation** after a first
message.

## Export and import

`src/export.ts` writes conversations as JSON Lines (`exportConversations`,
`bin/export.mjs`) and reads them back (`importConversations`,
`bin/import.mjs conversations`). People are named by email, never by id, so
a file moves between installs and from another tool's export. An imported
conversation gets a new reference and keeps the old one in
`context.imported`; it starts no SLA clock.
