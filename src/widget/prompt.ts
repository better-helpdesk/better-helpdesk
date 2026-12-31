import { useEffect, useRef, useState } from 'react';

import type { Locale } from '../config';

/** An automated message this person may see on a page, as `widget/session` lists it. */
export type Prompt = {
  id: string;
  text: string;
  lang: Locale;
  /** Proves to the server that this person was offered this text. */
  token: string;
  once: 'visit' | 'person' | { days: number };
  on:
    | {
        page: {
          path?: string | { source: string; flags: string };
          afterSeconds: number;
        };
      }
    | { event: string };
};

/** What the page reported, each with the path it was reported on. */
export type Reported = Map<string, string>;

const SHOWN_KEY = 'helpdesk-prompts';
const DAY = 86_400_000;
const TEXT_FIELD =
  'textarea, select, input:not([type="button"], [type="checkbox"], [type="color"], [type="file"], [type="image"], [type="radio"], [type="range"], [type="reset"], [type="submit"])';

const bare = (path: string) => path.replace(/\/+$/, '') || '/';

function onPage(path: string | { source: string; flags: string } | undefined) {
  if (path === undefined) return true;
  if (typeof path === 'string') return bare(path) === bare(location.pathname);
  try {
    return new RegExp(path.source, path.flags).test(
      location.pathname.slice(0, 1000)
    );
  } catch {
    // Syntax this browser does not know yet.
    return false;
  }
}

/** Someone who is typing, or in a dialog of the page, is not to be interrupted. */
function isBusy() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement)
    active = active.shadowRoot.activeElement;
  return (
    active?.matches(TEXT_FIELD) ||
    (active instanceof HTMLElement && active.isContentEditable) ||
    [
      ...document.querySelectorAll(
        'dialog[open], [role="dialog"][aria-modal="true"]'
      ),
    ].some(dialog => dialog.checkVisibility?.() ?? true)
  );
}

const storeOf = ({ once }: Prompt) =>
  once === 'visit' ? sessionStorage : localStorage;

function shownIn(prompt: Prompt, key: string): Record<string, unknown> {
  try {
    const stored = JSON.parse(storeOf(prompt).getItem(key) ?? '{}');
    return stored && typeof stored === 'object' ? stored : {};
  } catch {
    return {};
  }
}

/** `seen` stands in where the browser stores nothing. */
function wasShown(prompt: Prompt, key: string, seen: Map<string, number>) {
  const { id, once } = prompt;
  return [shownIn(prompt, key)[id], seen.get(id)].some(at =>
    typeof once === 'object'
      ? typeof at === 'number' && at > Date.now() - once.days * DAY
      : at !== undefined
  );
}

function remember(prompt: Prompt, key: string) {
  try {
    storeOf(prompt).setItem(
      key,
      JSON.stringify({ ...shownIn(prompt, key), [prompt.id]: Date.now() })
    );
  } catch {
    // Then it is remembered until the page is loaded again.
  }
}

/**
 * The prompt to show beside the launcher, once its page and its moment have
 * come. Which ones to offer is the server's to decide; the pages someone
 * opens and what a page reports never leave the browser.
 */
export function usePrompt({
  api,
  prompts,
  reported,
  blocked,
}: {
  api: string;
  prompts: Prompt[];
  reported: Reported;
  /** The panel is open, or an answer from a person waits in it. */
  blocked: boolean;
}) {
  const [shown, setShown] = useState<string | null>(null);
  const page = useRef({ path: location.pathname, seconds: 0, greeted: false });
  const [seen] = useState(() => new Map<string, number>());
  const key = `${SHOWN_KEY}:${api.replace(/\/$/, '')}`;

  useEffect(() => {
    if (blocked) setShown(null);
  }, [blocked]);

  useEffect(() => {
    if (prompts.length === 0 || blocked) return;
    const holds = ({ on }: Prompt) =>
      'event' in on ? reported.has(on.event) : onPage(on.page.path);
    // Looked at every second, as a client-side navigation tells nobody.
    const timer = setInterval(() => {
      if (document.hidden) return;
      if (page.current.path !== location.pathname)
        page.current = { path: location.pathname, seconds: 0, greeted: false };
      page.current.seconds += 1;
      for (const [event, path] of reported)
        if (path !== location.pathname) reported.delete(event);

      const current = prompts.find(p => p.id === shown);
      if (current && holds(current)) {
        // It may have come along from the page before.
        page.current.greeted = true;
        return;
      }
      if (shown !== null) setShown(null);
      if (isBusy()) return;
      const { seconds, greeted } = page.current;
      const next = prompts.find(
        p =>
          holds(p) &&
          // One a page, or the next would follow as soon as the first is closed.
          ('event' in p.on ||
            (!greeted && seconds >= p.on.page.afterSeconds)) &&
          !wasShown(p, key, seen)
      );
      if (!next) return;
      page.current.greeted = true;
      seen.set(next.id, Date.now());
      remember(next, key);
      setShown(next.id);
    }, 1000);
    return () => clearInterval(timer);
  }, [prompts, reported, blocked, shown, key, seen]);

  return {
    prompt: blocked ? null : (prompts.find(p => p.id === shown) ?? null),
    dismiss: () => setShown(null),
  };
}
