import { type Ref, useEffect, useRef, useState } from 'react';

import { ApiError } from '../ui/api';
import { dateLocale } from '../ui/i18n';
import { useAdmin } from './context';
import { ContactPicker } from './pickers';
import { Avatar, Section, useConfirm } from './ui';

/** Someone who can read a conversation, or was removed from it. */
export type Person = {
  id: string;
  name: string | null;
  email: string | null;
  /** The conversation is filed under them. */
  main: boolean;
  unconfirmed: boolean;
  /** A merge closed it for them until their address is proven. */
  locked: boolean;
  removedAt: string | null;
  /** Replies go to them by email. */
  mailed: boolean;
  /** Every contact of theirs on it. */
  contactIds: string[];
};

export const called = (p: { name: string | null; email?: string | null }) =>
  p.name ?? p.email ?? '?';

/** How many can read it beside the main contact. */
export const othersOn = (people: Person[]) =>
  people.filter(p => !p.main && !p.removedAt && !p.locked).length;

/** Whether replies get to them, in the widget or, where the host sends any, by email. */
export const isReached = (p: Person, email = false) =>
  !p.removedAt && (!p.locked || (email && p.mailed));

/** Who is on the conversation, and adding and removing them. */
export function People({
  ref,
  conversationId,
  inbox,
  people,
  sharedWith,
  refresh,
  announce,
}: {
  ref: Ref<HTMLDetailsElement>;
  conversationId: string;
  inbox: string;
  people: Person[];
  /** The company whose people can all read it. */
  sharedWith: string | null;
  refresh: () => Promise<void>;
  announce: (text: string) => void;
}) {
  const { api, t, me, locale, readOnly } = useAdmin();
  const confirm = useConfirm(t);
  const root = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const active = people.filter(p => !p.removedAt);
  const removed = people.filter(p => p.removedAt);
  const mailed = active.filter(p => p.mailed);
  const reached = active.filter(p => isReached(p, me.email));
  const removing = useRef(new Set<string>());
  // Removed, or about to be, while the list may still show them as before.
  const gone = useRef(new Set<string>());
  useEffect(() => {
    for (const p of people) if (p.removedAt) gone.current.delete(p.id);
  }, [people]);
  // As they were before the change; focus goes to their row once it has moved.
  const moving = useRef<Person | null>(null);
  useEffect(() => {
    const was = moving.current;
    const now = people.find(p => p.id === was?.id);
    if (
      !was ||
      !now ||
      (was.removedAt === now.removedAt && was.locked === now.locked)
    )
      return;
    moving.current = null;
    if (document.activeElement !== document.body) return;
    root.current
      ?.querySelector<HTMLElement>(`[data-person="${was.id}"] button`)
      ?.focus();
  }, [people]);

  const names = new Intl.ListFormat(dateLocale(locale)).format(
    mailed.map(called)
  );

  /** Whether the server made it; the list may not show it yet. */
  const change = async (
    work: () => Promise<unknown>,
    done: string,
    /** Whose row takes focus, as the one that had it moves to the other list. */
    person?: Person
  ) => {
    setFailed(null);
    try {
      await work();
    } catch (error) {
      setFailed(
        t(
          error instanceof ApiError && error.code === 'removed'
            ? 'admin.addKeptOut'
            : 'admin.error'
        )
      );
      return false;
    }
    moving.current = person ?? null;
    await refresh();
    announce(done);
    return true;
  };
  const path = `agent/conversations/${conversationId}/participants`;
  const remove = async (person: Person) => {
    if (removing.current.has(person.id)) return;
    const name = called(person);
    const left = reached.filter(p => !gone.current.has(p.id));
    if (
      left.length === 1 &&
      left[0] === person &&
      !sharedWith &&
      !(await confirm.ask(
        t('admin.removeLast', { name }),
        t('admin.removePerson')
      ))
    )
      return;
    const before = gone.current.has(person.id);
    removing.current.add(person.id);
    gone.current.add(person.id);
    const done = await change(
      () => api(`${path}/${person.id}`, { method: 'DELETE' }),
      t('admin.personRemoved', { name }),
      person
    );
    removing.current.delete(person.id);
    if (!done && !before) gone.current.delete(person.id);
  };
  /** Of someone who only claims their address, it asks first, under the name of `action`. */
  const letIn = async (person: Person, action: string) => {
    const name = called(person);
    const known =
      person.name && person.email ? `${person.name} (${person.email})` : name;
    if (
      person.unconfirmed &&
      !(await confirm.ask(
        t('admin.giveAccessConfirm', { person: known }),
        t(action)
      ))
    )
      return;
    await change(
      () => api(path, { body: { contactId: person.id } }),
      t('admin.personAdded', { name }),
      person
    );
  };
  const add = async (
    picked: { name: string | null; email?: string | null },
    body: { contactId: string } | { email: string }
  ) => {
    const { name, email } = picked;
    const person = name && email ? `${name} (${email})` : called(picked);
    const told = email && me.invitingInboxes?.includes(inbox);
    const sure = await confirm.ask(
      t(told ? 'admin.addConfirmMail' : 'admin.addConfirm', { person }),
      t('admin.addPerson'),
      'sa-primary'
    );
    if (sure) {
      await change(
        () => api(path, { body }),
        t('admin.personAdded', { name: called(picked) })
      );
    }
    // The option that led here is gone either way.
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLElement>('input[type="search"]')?.focus()
    );
  };

  const row = (p: Person) => (
    <li
      key={p.id}
      className={p.locked ? 'sa-person sa-locked' : 'sa-person'}
      data-person={p.id}>
      <Avatar name={called(p)} />
      <span>
        <span className={p.removedAt ? 'sa-muted' : undefined}>
          {called(p)}
        </span>
        <span className="sa-fine">
          {[
            p.main && t('admin.mainContact'),
            p.name && p.email,
            p.unconfirmed && t('admin.unverified'),
            p.locked && t('admin.noAccess'),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      {!readOnly && (
        <span className="sa-person-actions">
          {p.locked && (
            <button
              type="button"
              className="sa-link sa-quiet"
              aria-label={t('admin.giveAccessLabel', { name: called(p) })}
              onClick={() => void letIn(p, 'admin.giveAccess')}>
              {t('admin.giveAccess')}
            </button>
          )}
          <button
            type="button"
            className="sa-link sa-quiet"
            aria-label={t(
              p.removedAt ? 'admin.addBackLabel' : 'admin.removePersonLabel',
              { name: called(p) }
            )}
            onClick={() =>
              void (p.removedAt ? letIn(p, 'admin.addBack') : remove(p))
            }>
            {t(p.removedAt ? 'admin.addBack' : 'admin.removePerson')}
          </button>
        </span>
      )}
    </li>
  );

  return (
    <Section ref={ref} name="participants" title={t('admin.participants')}>
      <div ref={root} className="sa-people">
        {active.length > 0 && <ul>{active.map(row)}</ul>}
        {reached.length === 0 && !sharedWith && (
          <p className="sa-viewing-warning">{t('admin.noReaders')}</p>
        )}
        {sharedWith && (
          <p className="sa-fine">
            {t('admin.sharedWith', { company: sharedWith })}
          </p>
        )}
        {me.email && active.length > 1 && (
          <p className="sa-fine">
            {mailed.length === active.length
              ? t('admin.mailedAll')
              : mailed.length === 0
                ? t('admin.mailedNone')
                : mailed.length === 1
                  ? t('admin.mailedOne', { name: names })
                  : t('admin.mailedSome', { names })}
          </p>
        )}
        {!readOnly && (
          <ContactPicker
            label={t('admin.addParticipant')}
            // Whoever typed an address is not its holder: only "Add back" on
            // their own row lets them in again, and the address stays on offer.
            hidden={people
              .filter(p => !p.removedAt || p.unconfirmed)
              .flatMap(p => p.contactIds)}
            taken={active.flatMap(p => (!p.unconfirmed && p.email) || [])}
            onPick={contact => {
              const back = removed.find(p => p.contactIds.includes(contact.id));
              void (back
                ? letIn(back, 'admin.addBack')
                : add(contact, { contactId: contact.id }));
            }}
            onAddress={email => {
              const back = removed.find(
                p =>
                  !p.unconfirmed &&
                  p.email?.toLowerCase() === email.toLowerCase()
              );
              void (back
                ? letIn(back, 'admin.addBack')
                : add({ name: null, email }, { email }));
            }}
          />
        )}
        {failed && (
          <p className="sa-error" role="alert">
            {failed}
          </p>
        )}
        {removed.length > 0 && (
          <>
            <h4 className="sa-eyebrow">{t('admin.removed')}</h4>
            <ul>{removed.map(row)}</ul>
          </>
        )}
      </div>
      {confirm.node}
    </Section>
  );
}

/** "and 2 others" beside the main contact's name; leads to the list. */
export function OthersLink({
  people,
  onOpen,
}: {
  people: Person[];
  onOpen: () => void;
}) {
  const { t } = useAdmin();
  const text = othersText(t, people);
  return (
    text && (
      <button type="button" className="sa-link sa-quiet" onClick={onOpen}>
        {text}
      </button>
    )
  );
}

export function othersText(
  t: ReturnType<typeof useAdmin>['t'],
  people: Person[]
) {
  const count = othersOn(people);
  return count === 0
    ? null
    : count === 1
      ? t('admin.othersOne')
      : t('admin.others', { count: String(count) });
}
