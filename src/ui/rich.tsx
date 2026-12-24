import { createElement, Fragment, type ReactNode } from 'react';

import { referencePattern } from '../domain';

/**
 * The message format: plain text with a small Markdown subset, so a body reads
 * fine wherever it lands unrendered (email, search, an AI prompt).
 *
 *   **bold**  _italic_  ++underline++  [text](https://…)  bare https://… links
 *   "- item" and "1. item" lines make lists; a blank line starts a paragraph.
 *   A line of three or more backticks opens a code block, kept verbatim until
 *   a line of at least as many backticks.
 */

export type Inline =
  | { type: 'text'; text: string }
  // `mark` comes from a search, never from the text.
  | { type: 'strong' | 'em' | 'u' | 'mark'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

export type Block =
  | { type: 'p'; lines: Inline[][] }
  | { type: 'ul'; items: Inline[][] }
  // `start`: the source's first number ("15. Oktober" stays 15).
  | { type: 'ol'; items: Inline[][]; start: number }
  | { type: 'pre'; text: string };

const BULLET = /^\s*[-*•]\s+/;
const NUMBER = /^\s*(\d+)[.)]\s+/;
// Anything after the backticks (a language tag) is dropped.
const FENCE = /^\s*(`{3,})[^`]*$/;

// Earliest match wins; `_` italics need a non-word character on each side so
// snake_case and file_names stay text. The bounds keep a crafted body (a
// thousand unclosed `**`) from making each scan quadratic.
const INLINE =
  /\[([^\]\n]{1,500})\]\(([^)\s]{1,2000})\)|\*\*(?=\S)([\s\S]{1,1000}?)(?<=\S)\*\*|\+\+(?=\S)([\s\S]{1,1000}?)(?<=\S)\+\+|(?<![\p{L}\p{N}_])_(?=\S)([\s\S]{1,1000}?)(?<=\S)_(?![\p{L}\p{N}_])|(https?:\/\/[^\s<>()]{0,2000}[^\s<>().,;:!?'"])/u;

/** The first `max` characters, or one fewer where that would keep half an emoji. */
export const clip = (text: string, max: number) =>
  text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '');

/** `[label](url)` becomes `label (url)`, so the target shows wherever only labels do. */
export function unlabelLinks(text: string) {
  return text.replace(
    /\[([^\]\n]{1,500})\]\(([^)\s]{1,2000})\)/g,
    (_, label: string, href: string) =>
      label.trim() === href ? href : `${label} (${href})`
  );
}

/** Only these open as links; anything else stays text. */
export function safeHref(href: string) {
  return /^(https?:\/\/|mailto:)/i.test(href) ? href : null;
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest) {
    const match = INLINE.exec(rest);
    if (!match) {
      out.push({ type: 'text', text: rest });
      break;
    }
    if (match.index > 0) {
      out.push({ type: 'text', text: rest.slice(0, match.index) });
    }
    const [whole, label, href, strong, underline, em, url] = match;
    if (label !== undefined && href !== undefined) {
      const safe = safeHref(href);
      out.push(
        safe
          ? { type: 'link', href: safe, children: parseInline(label) }
          : { type: 'text', text: whole }
      );
    } else if (strong !== undefined) {
      out.push({ type: 'strong', children: parseInline(strong) });
    } else if (underline !== undefined) {
      out.push({ type: 'u', children: parseInline(underline) });
    } else if (em !== undefined) {
      out.push({ type: 'em', children: parseInline(em) });
    } else if (url !== undefined) {
      out.push({
        type: 'link',
        href: url,
        children: [{ type: 'text', text: url }],
      });
    }
    rest = rest.slice(match.index + whole.length);
  }
  return out;
}

/** `text` between backtick lines longer than any run of backticks inside it. */
export function fence(text: string) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(r => r.length));
  const marks = '`'.repeat(Math.max(3, longest + 1));
  return `${marks}\n${text}\n${marks}`;
}

export function parseRich(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: Inline[][] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'p', lines: paragraph });
    paragraph = [];
  };
  let code: { fence: string; lines: string[] } | null = null;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (code) {
      const close = line.trim();
      if (/^`+$/.test(close) && close.length >= code.fence.length) {
        blocks.push({ type: 'pre', text: code.lines.join('\n') });
        code = null;
      } else code.lines.push(line);
      continue;
    }
    const fence = FENCE.exec(line)?.[1];
    if (fence) {
      flush();
      code = { fence, lines: [] };
      continue;
    }
    const kind = BULLET.test(line) ? 'ul' : NUMBER.test(line) ? 'ol' : null;
    if (kind) {
      flush();
      const item = parseInline(
        line.replace(kind === 'ul' ? BULLET : NUMBER, '')
      );
      const last = blocks.at(-1);
      if (last?.type === kind) last.items.push(item);
      else if (kind === 'ul') blocks.push({ type: 'ul', items: [item] });
      else {
        const start = Number(NUMBER.exec(line)?.[1] ?? 1);
        blocks.push({ type: 'ol', items: [item], start });
      }
    } else if (line.trim() === '') {
      flush();
    } else {
      paragraph.push(parseInline(line));
    }
  }
  flush();
  if (code) blocks.push({ type: 'pre', text: code.lines.join('\n') });
  return blocks;
}

function inlineText(nodes: Inline[]): string {
  return nodes
    .map(n => (n.type === 'text' ? n.text : inlineText(n.children)))
    .join('');
}

/** The words without the markers, for previews, subjects and notifications. */
export function plainText(text: string) {
  return parseRich(text)
    .map(block =>
      block.type === 'pre'
        ? block.text
        : block.type === 'p'
          ? block.lines.map(inlineText).join('\n')
          : block.items
              .map(
                (item, i) =>
                  `${block.type === 'ul' ? '•' : `${block.start + i}.`} ${inlineText(item)}`
              )
              .join('\n')
    )
    .join('\n\n');
}

// Rendering -----------------------------------------------------------------

// Children passed as arguments need no keys; this output is derived and never
// reorders, so there is nothing a key would track.
const all = (nodes: ReactNode[]) => createElement(Fragment, null, ...nodes);

/** Where a link really goes, when its label says something else. */
function hostOf(node: Extract<Inline, { type: 'link' }>) {
  if (inlineText(node.children) === node.href) return null;
  try {
    const url = new URL(node.href);
    return url.protocol === 'mailto:' ? url.pathname : url.host;
  } catch {
    return node.href;
  }
}

type Options = {
  hosts: boolean;
  reference?: (reference: string) => ReactNode;
  /** Global; what counts as a reference. */
  references?: RegExp;
  /** Inside a link, where another link cannot go. */
  linked?: boolean;
  /** Global; what it matches is marked. */
  find?: RegExp;
};

const NUMBERED = referencePattern();

/** What a search for `query` finds, taken literally and in either case; null for a blank one. */
export function findPattern(query: string) {
  const literal = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return literal ? new RegExp(literal, 'gi') : null;
}

/** One line with what `find` matches in `mark` nodes, also where formatting splits a match. */
function marked(nodes: Inline[], find: RegExp): Inline[] {
  const hits = [...inlineText(nodes).matchAll(find)].map(match => ({
    from: match.index,
    to: match.index + match[0].length,
  }));
  let start = 0;
  const split = (node: Inline): Inline[] => {
    if (node.type !== 'text') {
      return [{ ...node, children: node.children.flatMap(split) }];
    }
    const part = (from: number, to: number): Inline[] =>
      from < to ? [{ type: 'text', text: node.text.slice(from, to) }] : [];
    const out: Inline[] = [];
    let last = 0;
    for (const hit of hits) {
      const from = Math.max(hit.from - start, 0);
      const to = Math.min(hit.to - start, node.text.length);
      if (from >= to) continue;
      out.push(...part(last, from), { type: 'mark', children: part(from, to) });
      last = to;
    }
    out.push(...part(last, node.text.length));
    start += node.text.length;
    return out;
  };
  return nodes.flatMap(split);
}

function withReferences(value: string, o: Options): ReactNode {
  if (!o.reference || o.linked) return value;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of value.matchAll(o.references ?? NUMBERED)) {
    if (match.index > last) parts.push(value.slice(last, match.index));
    parts.push(o.reference(match[0]));
    last = match.index + match[0].length;
  }
  if (last === 0) return value;
  if (last < value.length) parts.push(value.slice(last));
  return all(parts);
}

function inline(nodes: Inline[], o: Options): ReactNode {
  return all(
    nodes.map(node => {
      if (node.type === 'text') return withReferences(node.text, o);
      if (node.type === 'link') {
        const host = o.hosts && hostOf(node);
        const link = createElement(
          'a',
          {
            href: node.href,
            title: node.href,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          inline(node.children, { ...o, linked: true })
        );
        return host ? all([link, ` (${host})`]) : link;
      }
      return createElement(node.type, null, inline(node.children, o));
    })
  );
}

const line = (nodes: Inline[], o: Options) =>
  inline(o.find ? marked(nodes, o.find) : nodes, o);

/** The parts with `breaks` line breaks between each. */
function joined(parts: ReactNode[], breaks: number) {
  const out: ReactNode[] = [];
  for (const [i, part] of parts.entries()) {
    if (i > 0) for (let b = 0; b < breaks; b++) out.push(createElement('br'));
    out.push(part);
  }
  return all(out);
}

const lines = (rows: Inline[][], o: Options) =>
  joined(
    rows.map(row => line(row, o)),
    1
  );

function compactBlock(block: Block, o: Options) {
  if (block.type === 'pre') {
    return createElement(
      'code',
      { style: { whiteSpace: 'pre-wrap', fontFamily: 'monospace' } },
      block.text
    );
  }
  if (block.type === 'p') return lines(block.lines, o);
  return lines(
    block.items.map((item, n) => [
      {
        type: 'text' as const,
        text: block.type === 'ul' ? '• ' : `${block.start + n}. `,
      },
      ...item,
    ]),
    o
  );
}

type RenderCode = (text: string, shown: ReactNode) => ReactNode;

function block(b: Block, o: Options, code?: RenderCode) {
  if (b.type === 'pre') {
    const shown = o.find
      ? line([{ type: 'text', text: b.text }], { hosts: false, find: o.find })
      : b.text;
    return code
      ? code(b.text, shown)
      : createElement('pre', null, createElement('code', null, shown));
  }
  if (b.type === 'p') return createElement('p', null, lines(b.lines, o));
  return createElement(
    b.type,
    b.type === 'ol' && b.start !== 1 ? { start: b.start } : null,
    ...b.items.map(item => createElement('li', null, line(item, o)))
  );
}

/**
 * A message body, formatted. `compact` renders inline only (lists as "•"
 * lines), for places that already sit inside a paragraph, such as email.
 * `hosts` shows where each labelled link goes, for text someone else wrote.
 * `code` renders a code block, so a client UI can add its copy button; this
 * module also loads on the server, where hooks do not exist. It gets the code
 * and, to show, the same with what `find` matches marked.
 * `reference` renders each conversation reference (ACME-1042) outside links
 * and code, so the agent UI can link it to a search; `references` finds them,
 * by default the numbered ones.
 */
export function RichText({
  text,
  compact = false,
  hosts = false,
  code,
  reference,
  references,
  find,
}: {
  text: string;
  compact?: boolean;
  hosts?: boolean;
  code?: RenderCode;
  reference?: (reference: string) => ReactNode;
  references?: RegExp;
  find?: RegExp;
}) {
  const o = { hosts, reference, references, find };
  const blocks = parseRich(text);
  if (compact)
    return joined(
      blocks.map(b => compactBlock(b, o)),
      2
    );
  return createElement(
    'div',
    { className: 'rich' },
    ...blocks.map(b => block(b, o, code))
  );
}
