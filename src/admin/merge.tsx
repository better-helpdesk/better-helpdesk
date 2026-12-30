import { useEffect, useRef, useState } from 'react';

import type { ApiError } from '../ui/api';
import { useAdmin } from './context';
import { called, type Person } from './people';
import {
  type ConversationOption,
  ConversationPicker,
  conversationOption,
} from './pickers';
import { Dialog, useConfirm } from './ui';

/** Why the server refused, by its code. */
const REFUSED: Record<string, string> = {
  held: 'admin.mergeScheduled',
  removed: 'admin.mergeRemoved',
  changed: 'admin.mergeChanged',
  direction: 'admin.mergeDirection',
};

const customerOf = (people: Person[]) => people.find(p => p.main);

export function MergeDialog({
  open,
  onClose,
  onMerged,
  conversationId,
  reference: from,
  people,
  duplicates,
}: {
  open: boolean;
  onClose: () => void;
  onMerged: () => Promise<void>;
  conversationId: string;
  reference: string;
  people: Person[];
  duplicates: { conversationId: string; reference: string }[];
}) {
  const { api, t } = useAdmin();
  const confirm = useConfirm(t);
  const [suggested, setSuggested] = useState<ConversationOption[]>([]);
  const [failed, setFailed] = useState<string | null>(null);

  // The AI names duplicates by reference; a search finds their customers.
  const references = duplicates.map(d => d.reference).join(' ');
  useEffect(() => {
    if (!open || !references) return;
    let live = true;
    Promise.all(
      references
        .split(' ')
        .map(reference =>
          api<{ conversations: Parameters<typeof conversationOption>[0][] }>(
            `agent/conversations?q=${encodeURIComponent(reference)}`
          ).then(r =>
            r.conversations
              .map(conversationOption)
              .filter(o => o.reference === reference)
          )
        )
    )
      .then(found => {
        if (live) {
          setSuggested(found.flat().filter(o => o.id !== conversationId));
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, references, api, conversationId]);

  const named = (p: Person | undefined) => {
    const known = [
      p?.name && p.email,
      p?.unconfirmed && t('admin.unverified'),
    ].filter(Boolean);
    const name = called(p ?? { name: null });
    return known.length > 0 ? `${name} (${known.join(' · ')})` : name;
  };
  // A pick is over once the dialog closed or another one followed.
  const picked = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening and closing both end it.
  useEffect(() => void picked.current++, [open, conversationId]);
  const pick = async (target: ConversationOption) => {
    if (target.id === conversationId) return;
    const attempt = ++picked.current;
    const { reference } = target;
    setFailed(null);
    try {
      // The address decides who reads both, so the agent sees the one of now.
      const other = await api<{ people: Person[] }>(
        `agent/conversations/${target.id}`
      );
      if (attempt !== picked.current) return;
      const [mine, theirs] = [customerOf(people), customerOf(other.people)];
      const message =
        mine?.id === theirs?.id
          ? t('admin.confirmMergeConversation', { reference })
          : t('admin.confirmMergeOtherContact', {
              reference,
              from,
              mine: named(mine),
              theirs: named(theirs),
            });
      if (!(await confirm.ask(message, t('admin.mergeAction')))) return;
      await api(`agent/conversations/${conversationId}/merge`, {
        body: {
          targetId: target.id,
          seen: { source: mine?.email ?? null, target: theirs?.email ?? null },
        },
      });
    } catch (e) {
      if (attempt !== picked.current) return;
      const { code } = e as ApiError;
      setFailed(REFUSED[String(code)] ?? 'admin.mergeFailed');
      // The next attempt then names the address they go by now.
      if (code === 'changed') await onMerged();
      return;
    }
    onClose();
    await onMerged();
  };

  return (
    <Dialog open={open} title={t('admin.mergeInto')} onClose={onClose}>
      <div className="sa-dialog-body">
        <h2>{t('admin.mergeInto')}</h2>
        {suggested.length > 0 && (
          <p className="sa-fine">
            {t('admin.duplicates')}:{' '}
            {suggested.map(o => (
              <button
                key={o.id}
                type="button"
                className="sa-btn"
                onClick={() => pick(o)}>
                {o.name}
              </button>
            ))}
          </p>
        )}
        <ConversationPicker label={t('admin.mergeSearch')} onPick={pick} />
        {failed && (
          <p className="sa-error" role="alert">
            {t(failed)}
          </p>
        )}
        <div className="sa-dialog-foot">
          <button type="button" className="sa-btn" onClick={onClose}>
            {t('admin.cancel')}
          </button>
        </div>
      </div>
      {confirm.node}
    </Dialog>
  );
}
