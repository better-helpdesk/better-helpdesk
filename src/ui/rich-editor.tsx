import {
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import type { Translate } from './i18n';
import { fence, type Inline, parseRich, safeHref } from './rich';

type Format = 'bold' | 'italic' | 'underline' | 'ul' | 'ol' | 'pre' | 'link';

const URL_ONLY = /^(https?:\/\/|mailto:)\S+$/i;
const BARE_HOST = /^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$/;

// ponytail: an indentation sniff for plain-text pastes (a terminal, a console),
// so traces, JSON and YAML arrive as code; unindented log lines, and a reply
// with one indented line, stay text until the toolbar toggles them.
export const looksLikeCode = (text: string) =>
  text.trim().split('\n').length >= 3 &&
  (text.match(/^(\t| {2,})(?![-*•]\s|\d+[.)]\s)\S/gm)?.length ?? 0) >= 2;

const closest = (node: Node | null | undefined, selector: string) =>
  (node instanceof Element ? node : node?.parentElement)?.closest(selector);

// Markdown → editor HTML ------------------------------------------------------

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"]/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c
  );

function inlineHtml(nodes: Inline[]): string {
  return nodes
    .map(node => {
      if (node.type === 'text') return escapeHtml(node.text);
      const inner = inlineHtml(node.children);
      if (node.type === 'link') {
        return `<a href="${escapeHtml(node.href)}">${inner}</a>`;
      }
      const tag = node.type === 'strong' ? 'b' : node.type === 'em' ? 'i' : 'u';
      return `<${tag}>${inner}</${tag}>`;
    })
    .join('');
}

/** The message format as the editor's own markup: one div per line. */
export function richToHtml(text: string) {
  const blocks = parseRich(text);
  const html = blocks
    .map(block =>
      // The HTML parser drops a newline right after <pre>, so lead with one.
      // A trailing newline is dropped on the way back, so an ending blank
      // line gets a spare one.
      block.type === 'pre'
        ? `<pre>\n${escapeHtml(block.text)}${block.text.endsWith('\n') ? '\n' : ''}</pre>`
        : block.type === 'p'
          ? block.lines
              .map(line => `<div>${inlineHtml(line) || '<br>'}</div>`)
              .join('')
          : `<${block.type}${block.type === 'ol' && block.start !== 1 ? ` start="${block.start}"` : ''}>${block.items
              .map(item => `<li>${inlineHtml(item)}</li>`)
              .join('')}</${block.type}>`
    )
    .join('<div><br></div>');
  // A line after a closing code block, or the caret has no way out of it.
  return blocks.at(-1)?.type === 'pre' ? `${html}<div><br></div>` : html;
}

/** What a code element holds, as lines: breaks and line-wise children count. */
function codeText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof HTMLElement)) return '';
  if (node.tagName === 'BR') return '\n';
  const inner = [...node.childNodes].map(codeText).join('');
  // A line's trailing <br> only holds an empty line open.
  return /^(DIV|P|LI)$/.test(node.tagName)
    ? `\n${inner.replace(/\n$/, '')}`
    : inner;
}

// Editor or pasted HTML → Markdown -------------------------------------------

/** The editor's markup, or pasted HTML, reduced to the message format. */
export function htmlToRich(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // Kept out of the whitespace clean-up below until the end.
  const code: string[] = [];
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent ?? '')
        .replace(/[ \t\r\n]+/g, ' ')
        .replace(/\uE000/g, '');
    }
    if (!(node instanceof HTMLElement)) return '';
    const tag = node.tagName;
    if (tag === 'BR') return '\n';
    if (tag === 'SCRIPT' || tag === 'STYLE') return '';
    // A div with exactly white-space: pre is how code editors copy; pre-wrap
    // is everywhere in word processor HTML, so it does not count.
    if (tag === 'PRE' || (tag === 'DIV' && node.style.whiteSpace === 'pre')) {
      let text = [...node.childNodes].map(codeText).join('');
      // A line-wise first child adds a leading newline; a text or <br> last
      // child ends with the conventional one. Neither is a blank line.
      const line = (child: ChildNode | null) =>
        child instanceof HTMLElement && /^(DIV|P|LI)$/.test(child.tagName);
      if (line(node.firstChild)) text = text.replace(/^\n/, '');
      if (!line(node.lastChild)) text = text.replace(/\n$/, '');
      code.push(text);
      return `\n\n\uE000${code.length - 1}\uE000\n\n`;
    }
    if (tag === 'UL' || tag === 'OL') {
      const items = [...node.children].filter(c => c.tagName === 'LI');
      return `\n${items
        .map(
          (li, i) =>
            `${tag === 'OL' ? `${((node as HTMLOListElement).start || 1) + i}.` : '-'} ${walk(li).replace(/\n+/g, ' ').trim()}`
        )
        .join('\n')}\n`;
    }
    let text = [...node.childNodes].map(walk).join('');
    if (tag === 'A') {
      const href = safeHref(
        (node.getAttribute('href') ?? '').replace(/\uE000/g, '')
      );
      return href && text.trim() && !text.includes('\uE000')
        ? `[${text.trim()}](${href})`
        : text;
    }
    const style = node.style;
    const bold =
      tag === 'STRONG' ||
      (tag === 'B' && style.fontWeight !== 'normal') ||
      Number(style.fontWeight) >= 600 ||
      style.fontWeight === 'bold';
    const italic = tag === 'EM' || tag === 'I' || style.fontStyle === 'italic';
    const underline = tag === 'U' || style.textDecoration.includes('underline');
    if (bold || italic || underline) {
      // Per line: the parser splits lines before it reads markers, so a
      // pair spanning a <br> would show as literal ** on both lines.
      text = text
        .split('\n')
        .map(line => {
          const core = line.trim();
          if (!core || core.includes('\uE000')) return line;
          const at = line.indexOf(core);
          let marked = core;
          if (underline) marked = `++${marked}++`;
          if (italic) marked = `_${marked}_`;
          if (bold) marked = `**${marked}**`;
          return `${line.slice(0, at)}${marked}${line.slice(at + core.length)}`;
        })
        .join('\n');
    }
    // A div is one line (how editors break lines); a p is a paragraph.
    if (/^(P|H[1-6]|BLOCKQUOTE)$/.test(tag)) return `\n\n${text}\n\n`;
    if (/^(DIV|LI|TR)$/.test(tag)) return `\n${text.replace(/\n$/, '')}`;
    return text;
  };
  // A list item joins a code block onto its own line of text, and a fence
  // only opens and closes on a line of its own.
  return walk(doc.body)
    .replace(/\s*(\uE000\d+\uE000)\s*/g, '\n\n$1\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .replace(/\uE000(\d+)\uE000/g, (_, i) => fence(code[Number(i)] ?? ''));
}

// The editor -----------------------------------------------------------------

export type RichEditorHandle = {
  focus(): void;
  /** Puts text where the caret is, or last was, and the focus back behind it. */
  insert(text: string): void;
};

/** The selection, which inside a shadow root only the root itself knows. */
export function selectionIn(el: HTMLElement) {
  const root = el.getRootNode() as Document & {
    getSelection?: () => Selection | null;
  };
  return root.getSelection?.() ?? document.getSelection();
}

/** The selected range or the caret, when it is inside the element. */
function rangeIn(el: HTMLElement) {
  const selection = selectionIn(el);
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0).cloneRange();
  const root = el.getRootNode();
  if (
    !el.contains(range.commonAncestorContainer) &&
    root instanceof ShadowRoot &&
    'getComposedRanges' in selection
  ) {
    // Safari's range stops at the shadow root's host; only this one goes inside.
    const composed = selection.getComposedRanges as (
      from: ShadowRoot | { shadowRoots: ShadowRoot[] }
    ) => StaticRange[];
    let found: StaticRange | undefined;
    try {
      [found] = composed.call(selection, { shadowRoots: [root] });
    } catch {
      // Safari 17 takes the root itself.
      [found] = composed.call(selection, root);
    }
    if (found) {
      range.setStart(found.startContainer, found.startOffset);
      range.setEnd(found.endContainer, found.endOffset);
    }
  }
  return el.contains(range.commonAncestorContainer) ? range : null;
}

/** Not `addRange`: Safari ignores it for a range inside a shadow root. */
const select = (el: HTMLElement, range: Range) =>
  selectionIn(el)?.setBaseAndExtent(
    range.startContainer,
    range.startOffset,
    range.endContainer,
    range.endOffset
  );

/** Where the range is in the editor's box, as the custom properties the floating toolbar reads. */
function placeOf(el: HTMLElement, range: Range) {
  const box = el.getBoundingClientRect();
  const text = range.getBoundingClientRect();
  // A caret on an empty line has no box of its own.
  const at = text.height ? text : box;
  return {
    '--x': `${at.left - box.left - 8}px`,
    '--from': `${Math.max(at.top - box.top, 0)}px`,
    '--to': `${Math.min(at.bottom, box.bottom) - box.top}px`,
  } as CSSProperties;
}

function selectedPlace(el: HTMLElement) {
  const range = rangeIn(el);
  return range?.toString().trim() ? placeOf(el, range) : null;
}

export const isMac = () =>
  typeof navigator !== 'undefined' && /Mac|iP/.test(navigator.platform);

const COMMANDS: Record<Exclude<Format, 'link' | 'pre'>, string> = {
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  ul: 'insertUnorderedList',
  ol: 'insertOrderedList',
};

const ICONS: Record<Format, string> = {
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z',
  italic: 'M19 4h-9M14 20H5M15 4 9 20',
  underline: 'M6 4v6a6 6 0 0 0 12 0V4M4 20h16',
  ul: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  ol: 'M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1',
  pre: 'm16 18 6-6-6-6M8 6l-6 6 6 6',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
};
export const SHORTCUT: Partial<Record<Format, string>> = {
  bold: 'b',
  italic: 'i',
  underline: 'u',
  link: 'k',
};

/** What floats over selected text; the rest is on the docked toolbar. */
const FLOATING: Format[] = ['bold', 'italic', 'ul', 'ol', 'link'];

/**
 * A formatted text field whose value is the message format. Formatting shows
 * as it will be sent; the Markdown only exists in `value`.
 */
export function RichEditor({
  value,
  onChange,
  t,
  label,
  placeholder,
  toolbar = true,
  className = '',
  onKeyDown,
  readOnly = false,
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  t: Translate;
  label: string;
  placeholder?: string;
  /** Docked below the text, floating over what is selected, or none. */
  toolbar?: boolean | 'selection';
  className?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readOnly?: boolean;
  ref?: Ref<RichEditorHandle>;
}) {
  const el = useRef<HTMLDivElement>(null);
  const emitted = useRef<string | null>(null);
  const caret = useRef<Range | null>(null);
  const [linking, setLinking] = useState(false);
  const [url, setUrl] = useState('');
  const floating = toolbar === 'selection';
  const [at, setAt] = useState<CSSProperties | null>(null);

  // Content set from outside (a canned reply, a draft, a reset) replaces what
  // is shown; the editor's own edits come back round unchanged and are skipped.
  // Before paint, or the box shows its old text under its new label for a frame.
  useLayoutEffect(() => {
    const node = el.current;
    if (!node || value === emitted.current) return;
    node.innerHTML = richToHtml(value);
    emitted.current = value;
  }, [value]);

  useEffect(() => {
    const node = el.current;
    if (!floating || !node) return;
    let pressed = false;
    const track = () => {
      caret.current = rangeIn(node) ?? caret.current;
      const active = (node.getRootNode() as Document | ShadowRoot)
        .activeElement;
      // The toolbar and its link field keep the selection they opened for.
      const within = active !== node && node.parentElement?.contains(active);
      if (pressed || within) return;
      setLinking(false);
      setAt(active === node ? selectedPlace(node) : null);
    };
    // While the pointer is still selecting, a toolbar would be in its way.
    const press = () => {
      pressed = true;
      setAt(null);
    };
    const release = () => {
      if (!pressed) return;
      pressed = false;
      track();
    };
    node.addEventListener('pointerdown', press);
    node.addEventListener('scroll', track);
    document.addEventListener('pointerup', release);
    document.addEventListener('pointercancel', release);
    document.addEventListener('selectionchange', track);
    return () => {
      node.removeEventListener('pointerdown', press);
      node.removeEventListener('scroll', track);
      document.removeEventListener('pointerup', release);
      document.removeEventListener('pointercancel', release);
      document.removeEventListener('selectionchange', track);
    };
  }, [floating]);

  const emit = () => {
    const node = el.current;
    if (!node) return;
    const next = htmlToRich(node.innerHTML);
    emitted.current = next;
    onChange(next);
  };

  const focusEnd = () => {
    const node = el.current;
    if (!node) return;
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    select(node, range);
  };

  const keepCaret = () => {
    caret.current = (el.current && rangeIn(el.current)) ?? caret.current;
  };

  /** Focuses the text with the caret or the selection where it was left. */
  const resume = () => {
    keepCaret();
    focusEnd();
    if (el.current && caret.current) select(el.current, caret.current);
  };

  const insert = (text: string) => {
    resume();
    document.execCommand('insertText', false, text);
    emit();
  };

  useImperativeHandle(ref, () => ({ focus: focusEnd, insert }));

  const openLink = () => {
    const node = el.current;
    keepCaret();
    if (floating && node && caret.current) setAt(placeOf(node, caret.current));
    setUrl('');
    setLinking(true);
  };

  const closeLink = () => {
    setLinking(false);
    resume();
    if (floating && el.current) setAt(selectedPlace(el.current));
  };

  const applyLink = () => {
    const typed = url.trim();
    const href =
      safeHref(typed) ??
      (BARE_HOST.test(typed) ? safeHref(`https://${typed}`) : null);
    closeLink();
    if (!href) return;
    if (!caret.current || caret.current.collapsed) {
      document.execCommand(
        'insertHTML',
        false,
        `<a href="${escapeHtml(href)}">${escapeHtml(href)}</a>`
      );
    } else {
      document.execCommand('createLink', false, href);
      // Typing goes on behind the link instead of over it.
      if (floating && el.current) selectionIn(el.current)?.collapseToEnd();
    }
    setAt(null);
    emit();
  };

  const format = (f: Format) => {
    if (f === 'link') {
      openLink();
      return;
    }
    resume();
    if (f === 'pre') {
      const inCode = document.queryCommandValue('formatBlock') === 'pre';
      document.execCommand('formatBlock', false, inCode ? 'div' : 'pre');
    } else document.execCommand(COMMANDS[f]);
    emit();
  };

  const mac = isMac();
  const formats = floating ? FLOATING : (Object.keys(ICONS) as Format[]);

  const tools = linking ? (
    <div className="rt-link">
      <input
        type="url"
        aria-label={t('rich.linkUrl')}
        placeholder="https://…"
        // biome-ignore lint/a11y/noAutofocus: opened by the link button to type the address.
        autoFocus
        value={url}
        onChange={e => setUrl(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            applyLink();
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            closeLink();
          }
        }}
      />
      <button type="button" onClick={applyLink}>
        {floating ? t('rich.save') : t('rich.addLink')}
      </button>
    </div>
  ) : (
    <div className="rt-toolbar" role="toolbar" aria-label={t('rich.toolbar')}>
      {formats.map(f => {
        const name = t(`rich.${f}`);
        const key = SHORTCUT[f]?.toUpperCase();
        return (
          <button
            key={f}
            type="button"
            aria-label={name}
            title={key ? `${name} (${mac ? '⌘' : 'Ctrl+'}${key})` : name}
            // Keep focus, and with it the selection, in the editor.
            onMouseDown={e => e.preventDefault()}
            onClick={() => format(f)}>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true">
              <path d={ICONS[f]} />
            </svg>
          </button>
        );
      })}
    </div>
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape and focus bubble here from the text and its toolbar.
    <div
      className={`rt ${className}`.trim()}
      onKeyDown={event => {
        if (event.key !== 'Escape' || !floating || !at) return;
        if (event.defaultPrevented) return;
        event.preventDefault();
        setAt(null);
        el.current?.focus();
      }}
      onBlur={event => {
        const to = event.relatedTarget;
        if (!floating || !to || event.currentTarget.contains(to)) return;
        setLinking(false);
        setAt(null);
      }}>
      {/* biome-ignore lint/a11y/useSemanticElements: formatted text needs contentEditable, which a textarea cannot show. */}
      <div
        ref={el}
        className="rt-input"
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        tabIndex={0}
        contentEditable={!readOnly}
        aria-readonly={readOnly || undefined}
        suppressContentEditableWarning
        data-empty={value.trim() === '' || undefined}
        data-placeholder={placeholder}
        onInput={emit}
        onKeyDown={event => {
          const mod = event.metaKey || event.ctrlKey;
          const key = event.key.toLowerCase();
          // The link input lives in the toolbar, so without one ⌘K is not ours.
          const shortcut = (Object.keys(SHORTCUT) as Format[]).find(
            f => SHORTCUT[f] === key && (toolbar || f !== 'link')
          );
          if (mod && !event.shiftKey && !event.altKey && shortcut) {
            event.preventDefault();
            // The host binds ⌘K on the document, where React's root listener
            // also lives, so only an immediate stop keeps it from firing.
            event.nativeEvent.stopImmediatePropagation();
            format(shortcut);
            return;
          }
          if (
            event.key === 'Enter' &&
            event.shiftKey &&
            el.current &&
            closest(rangeIn(el.current)?.startContainer, 'li')
          ) {
            // The message format has no line break inside a list item.
            event.preventDefault();
            document.execCommand('insertParagraph');
            emit();
            return;
          }
          onKeyDown?.(event);
        }}
        onPaste={(event: ClipboardEvent<HTMLDivElement>) => {
          event.preventDefault();
          const text = event.clipboardData.getData('text/plain');
          const range = el.current && rangeIn(el.current);
          if (
            URL_ONLY.test(text.trim()) &&
            range &&
            !range.collapsed &&
            !URL_ONLY.test(range.toString().trim())
          ) {
            document.execCommand('createLink', false, text.trim());
          } else if (closest(range?.startContainer, 'pre')) {
            document.execCommand('insertText', false, text);
          } else {
            const html = event.clipboardData.getData('text/html');
            document.execCommand(
              'insertHTML',
              false,
              richToHtml(
                html
                  ? htmlToRich(html)
                  : looksLikeCode(text)
                    ? fence(
                        text.replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, '')
                      )
                    : text
              )
            );
          }
          emit();
        }}
      />
      {floating && (linking || at) && (
        <div className="rt-pop" style={at ?? undefined}>
          {tools}
        </div>
      )}
      {toolbar === true && tools}
    </div>
  );
}
