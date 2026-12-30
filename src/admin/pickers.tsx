import { useEffect, useState } from 'react';

import { useAdmin } from './context';
import { paths, Svg } from './ui';

type Option = {
  id: string;
  name: string | null;
  email?: string | null;
  /** Nobody proved that the address is theirs. */
  unconfirmed?: boolean;
};

export type ConversationOption = Option & {
  reference: string;
};

type ConversationRow = {
  id: string;
  reference: string;
  subject: string | null;
  contact: { name: string | null; email: string | null };
};

export const conversationOption = (c: ConversationRow): ConversationOption => ({
  id: c.id,
  name: [c.reference, c.subject].filter(Boolean).join(' '),
  email: c.contact.name ?? c.contact.email,
  reference: c.reference,
});

const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;

// Module-level so the search effect's dependencies stay stable.
const asOption = (row: never) => row;

function Picker<T extends Option>({
  label,
  path,
  field,
  onPick,
  toOption = asOption as (row: never) => T,
  hidden = [],
  taken = [],
  onAddress,
}: {
  label: string;
  path: string;
  field: 'contacts' | 'companies' | 'conversations';
  onPick: (option: T) => void;
  toOption?: (row: never) => T;
  /** Ids to leave out of the results. */
  hidden?: string[];
  /** Addresses not to offer, as their holder is there already. */
  taken?: string[];
  /** Offers an address nobody here has as an option of its own. */
  onAddress?: (email: string) => void;
}) {
  const { api, t } = useAdmin();
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<T[]>([]);
  const [searched, setSearched] = useState('');

  useEffect(() => {
    const q = query.trim();
    setSearched('');
    if (q.length < 2) {
      setOptions([]);
      return;
    }
    // An answer to an older search must not land on top of a newer one.
    let current = true;
    const show = (rows: never[]) => {
      if (!current) return;
      setOptions(rows.slice(0, 8).map(toOption));
      setSearched(q);
    };
    const timer = setTimeout(() => {
      api<Record<string, never[]>>(`${path}?q=${encodeURIComponent(q)}`)
        .then(r => show(r[field] ?? []))
        .catch(() => show([]));
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, api, path, field, toOption]);

  const shown = options.filter(o => !hidden.includes(o.id));
  // Someone who only claims the address does not stand in for its holder.
  const known = [
    ...taken,
    ...shown.filter(o => !o.unconfirmed).map(o => o.email),
  ].some(email => email?.toLowerCase() === searched.toLowerCase());

  return (
    <div>
      <input
        type="search"
        className="sa-input"
        aria-label={label}
        placeholder={label}
        value={query}
        onChange={e => setQuery(e.target.value)}
      />
      {shown.map(o => (
        <button
          key={o.id}
          type="button"
          className="sa-btn sa-option"
          onClick={() => {
            onPick(o);
            setQuery('');
          }}>
          {o.name ?? o.email}
          {o.email && o.name ? (
            <span className="sa-muted"> {o.email}</span>
          ) : null}
          {o.unconfirmed && (
            <span className="sa-muted"> · {t('admin.unverified')}</span>
          )}
        </button>
      ))}
      {onAddress && ADDRESS.test(searched) && !known && (
        <button
          type="button"
          className="sa-btn sa-option"
          onClick={() => {
            onAddress(searched);
            setQuery('');
          }}>
          <Svg d={paths.plus} />
          {t('admin.addAddress', { email: searched })}
        </button>
      )}
    </div>
  );
}

export const ContactPicker = (props: {
  label: string;
  onPick: (o: Option) => void;
  hidden?: string[];
  taken?: string[];
  onAddress?: (email: string) => void;
}) => <Picker {...props} path="agent/contacts" field="contacts" />;

export const CompanyPicker = (props: {
  label: string;
  onPick: (o: Option) => void;
}) => <Picker {...props} path="agent/companies" field="companies" />;

export const ConversationPicker = (props: {
  label: string;
  onPick: (o: ConversationOption) => void;
}) => (
  <Picker
    {...props}
    path="agent/conversations"
    field="conversations"
    toOption={conversationOption}
  />
);
