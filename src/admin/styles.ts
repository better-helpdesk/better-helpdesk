export const adminCss = `
.sa {
  --a-accent: var(--helpdesk-accent, #0c2034);
  --a-accent-hover: var(--helpdesk-accent-hover, #243b53);
  --a-accent-fg: var(--helpdesk-accent-fg, #f0f4f8);
  --a-bg: var(--helpdesk-bg, #ffffff);
  --a-fg: var(--helpdesk-fg, #0c2034);
  --a-muted: var(--helpdesk-muted, #486581);
  --a-border: var(--helpdesk-border, #e6e9ef);
  --a-subtle: var(--helpdesk-subtle, #f6f7f9);
  --a-head: var(--helpdesk-header-bg, #d9e2ec);
  --a-note-border: var(--helpdesk-note-border, #f0b429);
  --a-note: var(--helpdesk-note, color-mix(in srgb, var(--a-note-border) 12%, var(--a-bg)));
  --a-danger: var(--helpdesk-danger, #cf1124);
  --a-warn: var(--helpdesk-warning, #b44d12);
  --a-focus: var(--helpdesk-focus, #f55068);
  --a-radius: var(--helpdesk-radius, 10px);
  --a-r-control: calc(var(--a-radius) - 2px);
  --a-r-inset: calc(var(--a-radius) - 1px);
  --a-r-inner: calc(var(--a-radius) - 4px);
  --a-r-dialog: calc(var(--a-radius) + 4px);
  --a-shadow-color: color-mix(in srgb, var(--a-fg) 14%, transparent);
  --a-highlight: inset 0 1px 0 color-mix(in srgb, var(--a-fg) 4%, transparent);
  --a-shadow-pop: var(--a-highlight), 0 8px 24px var(--a-shadow-color);
  --a-shadow-dialog: var(--a-highlight), 0 24px 64px color-mix(in srgb, var(--a-fg) 25%, transparent);
  color: var(--a-fg);
  font-size: 14px;
  line-height: 1.45;
  display: grid;
  /* One column no wider than the container, so a one-line bar cannot widen the page. */
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  container-type: inline-size;
}
.sa * { box-sizing: border-box; }
/* The browser's own margins would add to every gap, and a host with a CSS reset would see another layout. */
.sa :where(h2, h3, h4, p, ul, ol, dl, dd) { margin: 0; }
/* Safari ignores scrollbar-color and gets the pseudo-elements; elsewhere they would be ignored anyway. */
@supports (scrollbar-color: auto) {
  .sa { scrollbar-color: color-mix(in srgb, var(--a-fg) 22%, transparent) transparent; }
  .sa, .sa * { scrollbar-width: thin; }
}
@supports not (scrollbar-color: auto) {
  .sa ::-webkit-scrollbar { width: 10px; height: 10px; }
  .sa ::-webkit-scrollbar-track { background: transparent; }
  .sa ::-webkit-scrollbar-thumb { border: 3px solid transparent; border-radius: 999px; background: color-mix(in srgb, var(--a-fg) 22%, transparent) padding-box; }
  .sa ::-webkit-scrollbar-thumb:hover { background-color: color-mix(in srgb, var(--a-fg) 40%, transparent); }
}
.sa button, .sa input, .sa select, .sa textarea { font: inherit; color: inherit; }
.sa :where(button, select, summary, [type="checkbox"], [type="radio"], label:has([type="checkbox"], [type="radio"])) { cursor: pointer; }
.sa ::-webkit-calendar-picker-indicator { cursor: pointer; }
.sa :where(:disabled, label:has(:disabled)) { cursor: default; }
.sa a { color: inherit; }
.sa :focus-visible { outline: 2px solid var(--a-focus); outline-offset: 2px; }
.sa .num { font-variant-numeric: tabular-nums; }

/*
 * Top-level section chrome: a rail of tabs on a hairline, one level above the
 * page's own .sa-seg filter, so an agent never reads the two as one control.
 * Weight is uniform — switching it on the active tab would reflow the row.
 */
.sa-nav {
  display: flex; align-items: stretch; gap: 2px; height: 44px; padding: 0 5px;
  border-bottom: 1px solid var(--a-border);
  overflow-x: auto; overflow-y: hidden; scrollbar-width: none; scroll-padding-inline: 16px;
}
.sa-nav::-webkit-scrollbar { display: none; }
.sa .sa-nav button {
  position: relative; flex: none; height: 100%; padding: 0 12px;
  border: 0; border-radius: var(--a-r-control) var(--a-r-control) 0 0; background: transparent;
  color: var(--a-muted); font-size: 13px; font-weight: 600; white-space: nowrap;
  transition: color 150ms cubic-bezier(0.2, 0, 0, 1);
}
/* The marker grows from the centre, so only transform and opacity animate. */
.sa .sa-nav button::after {
  content: ''; position: absolute; left: 12px; right: 12px; bottom: -1px; height: 2px;
  border-radius: min(2px, var(--a-r-inner)) min(2px, var(--a-r-inner)) 0 0; background: color-mix(in srgb, var(--a-fg) 25%, transparent);
  transform: scaleX(0); transition: transform 150ms cubic-bezier(0.2, 0, 0, 1);
}
.sa .sa-nav button:hover { color: var(--a-fg); }
.sa .sa-nav button:hover::after { transform: scaleX(1); }
.sa .sa-nav button:active { transform: translateY(1px); }
.sa .sa-nav button[aria-current="page"] { color: var(--a-fg); }
.sa .sa-nav button[aria-current="page"]::after { background: var(--a-accent); transform: scaleX(1); }
/* An offset ring would be clipped by the scroll container at either end. */
.sa .sa-nav :focus-visible { outline-offset: -2px; }
@media (prefers-reduced-motion: reduce) {
  .sa .sa-nav button, .sa .sa-nav button::after { transition: none; }
}
/* Six labels cannot fit a phone; the fade says the rail scrolls. */
@container (max-width: 720px) {
  .sa-nav { mask-image: linear-gradient(90deg, var(--a-fg) 0 calc(100% - 20px), transparent); }
}
/* Who you are and whether you are away sit at the rail's end, apart from any one page. */
.sa-rail { display: flex; }
.sa-rail .sa-nav { flex: 1; min-width: 0; }
.sa-me { flex: none; display: flex; align-items: center; gap: 4px; padding-left: 12px; border-bottom: 1px solid var(--a-border); }
.sa .sa-me > .sa-btn { height: 32px; font-size: 13px; }
.sa .sa-me > .sa-btn:not(.sa-icon) { padding-inline: 10px; }
.sa-me > :is(.sa-avatar, .sa-chip) { margin-inline-start: 4px; }
@container (max-width: 720px) { .sa-me > .sa-avatar { display: none; } }

.sa-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.sa-toolbar .sa-grow { flex: 1; min-width: 200px; }
.sa-toolbar > :is(h3, .sa-grow:empty) { min-width: 0; }
.sa-toolbar > form.sa-grow { max-width: 400px; }
.sa-toolbar > .sa-primary { margin-inline-start: auto; }
.sa-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; white-space: nowrap; }
.sa-toggle input { margin: 0; accent-color: var(--a-accent); }
.sa-props { display: grid; gap: 2px; margin: 0; padding: 0; border: 0; min-width: 0; }
.sa-prop { display: grid; grid-template-columns: minmax(0, 88px) minmax(0, 1fr); align-items: center; gap: 8px; min-width: 0; min-height: 32px; }
.sa-prop-label { font-size: 13px; color: var(--a-muted); overflow-wrap: anywhere; }
.sa .sa-prop > .sa-select { padding-right: 20px; background-position: calc(100% - 9px) 50%, calc(100% - 4px) 50%; text-overflow: ellipsis; }
.sa-prop > .sa-pill { justify-self: start; }
.sa-prop > .sa-fine { font-size: 14px; color: var(--a-fg); }
.sa-eyebrow { font-size: 11px; font-weight: 600; color: var(--a-muted); text-transform: uppercase; letter-spacing: 0.06em; }
/* A conversation's properties and the inbox's filters share one quiet control: text until hovered. */
:is(.sa-prop, .sa-filters .sa-field) > :is(.sa-select, .sa-input) { height: 32px; padding-left: 8px; margin-left: -8px; width: calc(100% + 8px); border-color: transparent; background-color: transparent; }
:is(.sa-prop, .sa-filters .sa-field) > :is(.sa-select, .sa-input):is(:hover, :focus) { border-color: var(--a-border); background-color: var(--a-bg); }
.sa-input, .sa-select, .sa-textarea {
  height: 36px; padding: 0 12px; border: 1px solid var(--a-border); border-radius: var(--a-r-control);
  background: var(--a-bg); width: 100%; font-size: 14px;
}
.sa-textarea { height: auto; min-height: 110px; padding: 10px 12px; resize: vertical; line-height: 1.5; }
.sa-select {
  appearance: none; padding-right: 32px; width: auto;
  background-image: linear-gradient(45deg, transparent 50%, var(--a-muted) 50%), linear-gradient(135deg, var(--a-muted) 50%, transparent 50%);
  background-position: calc(100% - 17px) 50%, calc(100% - 12px) 50%;
  background-size: 5px 5px; background-repeat: no-repeat;
}
.sa-input:focus, .sa-select:focus, .sa-textarea:focus { outline: 2px solid var(--a-focus); outline-offset: -1px; }

.sa-btn {
  height: 36px; padding: 0 14px; border: 1px solid var(--a-border); border-radius: var(--a-r-control);
  background: var(--a-bg); display: inline-flex; align-items: center; gap: 6px; font-weight: 500; white-space: nowrap;
  text-decoration: none; transition: transform 80ms ease-out;
}
.sa-btn:hover { background: var(--a-subtle); }
.sa .sa-btn:active:not(:disabled), .sa .sa-seg button:active { transform: translateY(1px); }
@media (prefers-reduced-motion: reduce) { .sa-btn { transition: none; } }
.sa-btn svg { width: 16px; height: 16px; }
.sa .sa-btn:disabled { opacity: 1; background: var(--a-subtle); color: var(--a-muted); cursor: default; }
.sa .sa-primary { background: var(--a-accent); border-color: var(--a-accent); color: var(--a-accent-fg); font-weight: 600; }
.sa .sa-primary:hover { background: var(--a-accent-hover); border-color: var(--a-accent-hover); }
.sa .sa-primary:disabled { border-color: transparent; background: color-mix(in srgb, var(--a-accent) 40%, var(--a-bg)); color: var(--a-accent-fg); }
.sa-ghost { border-color: transparent; background: transparent; }
.sa .sa-quiet { color: var(--a-muted); }
.sa-pill[data-status="open"] { color: var(--a-fg); }
.sa-pill[data-tone="muted"] { color: var(--a-muted); background: transparent; }
.sa-identity { display: flex; justify-content: space-between; gap: 8px; align-items: center; font-size: 13px; }
.sa-identity span:first-child { min-width: 0; overflow-wrap: anywhere; }
.sa-note-input { min-height: 36px !important; height: 36px; overflow: hidden; padding-top: 7px !important; padding-bottom: 7px !important; resize: none; transition: min-height 150ms, height 150ms; }
.sa-note-input:focus, .sa-note-input:not(:placeholder-shown) { min-height: 96px !important; height: 96px; overflow: auto; resize: vertical; }
.sa-pill[data-status="pending"] { color: var(--a-muted); }
.sa-pill[data-status="resolved"] { color: var(--a-muted); background: transparent; }
.sa-pill.sa-rating { align-self: center; }
.sa-pill[data-rating="bad"] { color: var(--a-danger); border-color: currentColor; background: transparent; }

.sa .sa-danger { color: var(--a-danger); }
.sa .sa-destructive { background: var(--a-danger); border-color: var(--a-danger); color: var(--a-bg); font-weight: 600; }
.sa .sa-destructive:hover { background: color-mix(in srgb, var(--a-danger) 85%, var(--a-fg)); }

/* 36px, not the app TabsList's 38: it shares a row with 36px inputs and selects. */
.sa-seg { margin: 0; min-width: 0; display: inline-flex; align-items: center; gap: 3px; height: 36px; padding: 3px; border-radius: var(--a-radius); background: var(--a-bg); border: 1px solid var(--a-border); }
.sa .sa-seg button { height: 100%; padding: 0 10px; border: 1px solid transparent; border-radius: var(--a-r-inner); background: transparent; color: var(--a-fg); font-size: 13px; font-weight: 500; white-space: nowrap; transition: background-color 120ms; }
.sa .sa-seg button:hover { background: var(--a-subtle); }
.sa .sa-seg button[aria-pressed="true"] { background: var(--a-accent); color: var(--a-accent-fg); }

.sa-card { border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-bg); padding: 16px; display: grid; gap: 12px; }
.sa-card > h3, .sa-card > .sa-toolbar > h3 { font-size: 14px; font-weight: 600; line-height: 20px; }
.sa-card > :is(h3, .sa-toolbar:has(> h3)) + .sa-muted { margin-top: -8px; }
.sa-card > p { max-width: 72ch; }
/* Rows with and without a button keep one height. */
.sa-card > .sa-toolbar:has(> .sa-grow) { min-height: 36px; }
/* A button without a frame ends where its label does, on the card's edge. */
.sa-card > .sa-toolbar > .sa-ghost:last-child { margin-inline-end: -14px; }
.sa-summary > .sa-toolbar > .sa-icon { margin-inline-end: -8px; }

.sa-table-wrap { position: relative; border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-bg); overflow: auto hidden; }
.sa-card .sa-table-wrap { border: 0; border-radius: 0; margin-inline: -16px; background: transparent; }
/* The last row's own padding is the card's bottom edge. */
.sa-card > .sa-table-wrap:last-child { margin-bottom: -16px; border-radius: 0 0 var(--a-r-inset) var(--a-r-inset); }
.sa-card .sa-table th { background: transparent; }
.sa-table { width: 100%; border-collapse: collapse; }
.sa-table th { text-align: left; font-weight: 600; background: var(--a-subtle); color: var(--a-muted); padding: 10px 16px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; white-space: nowrap; }
.sa-table td { padding: 12px 16px; border-top: 1px solid var(--a-border); vertical-align: middle; }
/* Inbox rows run to several lines; their pills sit on the first. */
.sa-table:has(.sa-cell) td { vertical-align: top; }
.sa-table tbody tr { cursor: pointer; }
.sa-table tbody tr:hover td, .sa-table tbody tr:focus-within td { background: var(--a-subtle); }
.sa-check input { display: block; width: 18px; height: 18px; margin: 0; accent-color: var(--a-accent); }
/* In the list's own column: the controls pair up, the count and Clear frame them. */
.sa-bulk { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: center; gap: 6px; padding: 10px 12px; border-top: 1px solid var(--a-border); background: var(--a-bg); box-shadow: 0 -8px 24px -12px var(--a-shadow-color); }
.sa-bulk > * { min-width: 0; width: 100%; }
.sa-bulk .sa-btn { justify-content: center; }
.sa-bulk .sa-tag-filter { width: 100%; }
.sa-bulk > .sa-ghost { justify-self: end; width: auto; }
.sa-bulk > .sa-count { font-size: 13px; font-weight: 600; }
.sa-table [data-unread] .sa-cell-title a { font-weight: 700; }
.sa-dot { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: var(--a-accent); vertical-align: middle; }
.sa .sa-seg .sa-count { font-weight: 400; opacity: .7; }
.sa-cell-title a { font-weight: 500; text-decoration: none; }
.sa-cell-title a:hover { text-decoration: underline; }
.sa-cell-title { display: grid; gap: 2px; min-width: 0; }
.sa-cell { display: flex; gap: 10px; align-items: flex-start; min-width: 240px; }
.sa-type { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--a-r-inner); color: var(--a-muted); background: var(--a-subtle); }
.sa-type svg { width: 15px; height: 15px; }
.sa-type[data-type="bug"] { color: var(--a-danger); background: color-mix(in srgb, var(--a-danger) 10%, var(--a-bg)); }
.sa-type[data-type="feature"] { color: var(--a-warn); background: color-mix(in srgb, var(--a-warn) 12%, var(--a-bg)); }
.sa-type[data-type="lead"] { color: var(--a-accent); background: color-mix(in srgb, var(--a-accent) 8%, var(--a-bg)); }
.sa-cell-title .sa-preview { color: var(--a-muted); font-weight: 400; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 60ch; }
.sa-empty { display: grid; justify-items: center; gap: 4px; padding: 48px 24px; text-align: center; }
.sa-empty strong { font-weight: 600; color: var(--a-fg); }
.sa-empty p { margin: 0; max-width: 46ch; color: var(--a-muted); text-wrap: balance; }
.sa-empty .sa-btn { margin-top: 12px; }
@container (max-width: 720px) { .sa-empty { padding: 32px 16px; } }

.sa-muted { color: var(--a-muted); font-size: 13px; }
.sa-fine { color: var(--a-muted); font-size: 12px; }
.sa-pill { display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--a-subtle); border: 1px solid var(--a-border); white-space: nowrap; }
.sa-pill-danger { color: var(--a-danger); border-color: color-mix(in srgb, var(--a-danger) 40%, var(--a-border)); }
.sa-pill[data-tone="high"] { color: var(--a-warn); border-color: currentColor; background: transparent; }
.sa-pill[data-tone="urgent"] { color: var(--a-danger); border-color: currentColor; background: transparent; }
.sa-pill[data-tone="late"] { color: var(--a-danger); }
.sa-pill[data-tone="soon"] { color: var(--a-warn); }
.sa-who { display: flex; align-items: center; gap: 10px; min-width: 0; }
.sa-people { display: grid; gap: 12px; }
.sa-people ul { display: grid; gap: 8px; padding: 0; list-style: none; }
.sa-person { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; align-items: center; gap: 10px; min-height: 36px; }
.sa-person > span:not(.sa-avatar) > span { display: block; overflow-wrap: anywhere; }
.sa-locked > .sa-person-actions { grid-column: 2; display: flex; flex-wrap: wrap; gap: 0 16px; margin-top: -6px; }
.sa .sa-person .sa-link { min-height: 28px; color: var(--a-muted); }
.sa .sa-option { display: block; width: 100%; margin-top: 4px; text-align: start; }
.sa-avatar { width: 28px; height: 28px; border-radius: 50%; flex: none; display: grid; place-items: center; font-size: 11px; font-weight: 700; background: var(--a-head); color: var(--a-fg); }
.sa-avatar > svg { width: 14px; height: 14px; color: var(--a-muted); }
.sa-avatar[data-agent="true"] { background: var(--a-accent); color: var(--a-accent-fg); }
.sa-viewers { display: inline-flex; vertical-align: middle; margin-inline-start: 6px; }
.sa-viewers .sa-avatar { width: 20px; height: 20px; font-size: 9px; box-shadow: 0 0 0 2px var(--a-bg); }
.sa-viewers .sa-avatar + .sa-avatar { margin-inline-start: -6px; }
.sa-viewing { display: flex; align-items: center; gap: 6px; }
.sa-viewing .sa-viewers { margin: 0; }
.sa-viewing-warning:empty { position: absolute; }
.sa-viewing-warning { margin: 0; font-size: 13px; color: var(--a-warn); }

.sa-page-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; min-height: 36px; }
.sa-page-head h2 { font-size: 18px; font-weight: 600; line-height: 32px; }
.sa .sa-page-head .sa-back { height: 32px; padding: 0 10px 0 6px; flex: none; }
.sa-split { display: grid; grid-template-columns: minmax(0, 1fr) clamp(260px, 24cqi, 360px); gap: 16px; align-items: start; }
.sa-split > * { min-width: 0; grid-template-columns: minmax(0, 1fr); }
/* Details stay a column to the right until the thread itself would be too narrow. */
@container (max-width: 640px) { .sa-split { grid-template-columns: minmax(0, 1fr); } }
/* With room to spare, the timeline sits beside the conversations instead of pushing them down; a company's table has more columns, so its page waits longer. */
@container (min-width: 1280px) {
  .sa-summary ~ .sa-split > .sa:first-child:has(> .sa-card + section.sa-card) { grid-template-columns: 300px minmax(0, 1fr); align-items: start; }
}
@container (min-width: 1680px) {
  .sa-split > .sa:first-child:has(> .sa-card + section.sa-card) { grid-template-columns: 300px minmax(0, 1fr); align-items: start; }
}
/* A company's own fields come first, across both. */
.sa-split > .sa > :first-child:nth-last-child(n + 3) { grid-column: 1 / -1; }
.sa-cols { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-items: start; }
@container (min-width: 1000px) { .sa-cols { grid-template-columns: repeat(2, minmax(0, 1fr)); } }

/*
 * The inbox is a row of panels that fill the window below the host's header,
 * each scrolling on its own: views, list, thread, details. Where they do not
 * all fit, the views become a menu, the details cover the thread, and in the
 * end the list and the thread take turns.
 */
.sa-panes { --sa-back: inline-flex; display: flex; gap: 8px; height: max(420px, calc(100dvh - var(--sa-panes-top, 0px) - 12px)); }
.sa-panes > * { min-width: 0; }
.sa-side, .sa-list-pane, .sa-none, .sa-convo-body, .sa-convo > aside { border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-bg); }
.sa-side { flex: none; width: clamp(180px, 15cqi, 232px); display: flex; flex-direction: column; overflow-y: auto; }
.sa-list-pane, .sa-thread-pane { flex: 1; }
.sa-list-pane { display: flex; flex-direction: column; overflow: hidden; }
.sa-panes[data-open] > .sa-list-pane, .sa-panes:not([data-open]) > .sa-thread-pane { display: none; }
@container (min-width: 860px) {
  .sa-panes:is([data-open], :not([data-open])) > .sa-list-pane { display: flex; flex: none; width: clamp(272px, 25cqi, 380px); }
  .sa-panes:is([data-open], :not([data-open])) > .sa-thread-pane { display: block; }
  .sa-panes { --sa-back: none; }
}
/* Set above: the thread is a container of its own, and the button goes by the width of all panels. */
.sa .sa-convo .sa-back { display: var(--sa-back); }

.sa-side-nav { flex: 1; display: grid; align-content: start; gap: 2px; padding: 8px; }
.sa-side-nav > .sa-eyebrow { margin: 16px 8px 4px; }
.sa .sa-side-nav button { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 36px; padding: 6px 8px; border: 0; border-radius: var(--a-r-control); background: transparent; font-size: 14px; font-weight: 500; text-align: start; }
.sa-side-nav button > span:not(.sa-side-count) { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-side-nav svg { flex: none; width: 16px; height: 16px; color: var(--a-muted); }
.sa .sa-side-nav button:hover { background: var(--a-subtle); }
.sa .sa-side-nav button[aria-current] { background: color-mix(in srgb, var(--a-accent) 9%, var(--a-bg)); font-weight: 600; }
.sa-side-nav button[aria-current] svg { color: var(--a-accent); }
.sa-side-count { color: var(--a-muted); font-size: 13px; font-weight: 400; }
.sa-side-pop { max-height: min(560px, 80dvh); overflow-y: auto; padding: 0; }
.sa-side-foot { display: grid; justify-items: start; gap: 10px; padding: 12px 16px; border-top: 1px solid var(--a-border); }

.sa .sa-icon { width: 32px; height: 32px; padding: 0; flex: none; justify-content: center; }
.sa .sa-icon:has(> .sa-count) { width: auto; padding: 0 6px 0 8px; }
.sa-list-head { flex: none; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 10px 12px 8px; border-bottom: 1px solid var(--a-border); }
.sa-list-head > form { display: grid; }
.sa-list-title { display: flex; align-items: center; gap: 2px; }
.sa-list-title h2 { flex: 1; min-width: 0; margin: 0; padding-inline: 4px; font-size: 16px; font-weight: 600; line-height: 32px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa .sa-title-menu { min-width: 0; margin-inline-end: auto; height: 32px; padding: 0 6px; font-size: 16px; font-weight: 600; }
.sa-title-menu > span { overflow: hidden; text-overflow: ellipsis; }
.sa-title-menu > svg { flex: none; }
.sa-list-sort { display: flex; align-items: center; gap: 6px; font-size: 13px; }
/* As wide as what is picked, not as the longest choice; where the browser cannot, they share the row. */
:is(.sa-list-sort, .sa-snooze) > .sa-select { field-sizing: content; }
@supports not (field-sizing: content) { .sa-list-sort > .sa-select { flex: 0 1 auto; } .sa .sa-snooze > .sa-select { width: 110px; text-overflow: ellipsis; } }
.sa-list-sort > .num { font-weight: 600; }
.sa-list-sort > .sa-grow { flex: 1; }
.sa-list-sort > .sa-check { width: 28px; display: grid; place-items: center; margin-inline-end: 4px; }
.sa .sa-list-sort > .sa-select { min-width: 0; height: 28px; padding: 0 20px 0 4px; margin-inline: -2px; border-color: transparent; background-color: transparent; background-position: calc(100% - 9px) 50%, calc(100% - 4px) 50%; font-size: 13px; font-weight: 600; text-overflow: ellipsis; }
.sa .sa-list-sort > .sa-select:not(:last-child) { flex: none; }
.sa .sa-list-sort > .sa-select:last-child { font-weight: 500; color: var(--a-muted); }
.sa .sa-list-sort > .sa-select:hover { background-color: var(--a-subtle); }
.sa-list-scroll { flex: 1; min-height: 0; overflow-y: auto; }

.sa-rows { margin: 0; padding: 0; list-style: none; }
.sa-rows > li { position: relative; display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 10px; padding: 12px; border-bottom: 1px solid var(--a-border); }
.sa-rows > li:hover { background: var(--a-subtle); }
.sa-rows > li[data-selected] { background: color-mix(in srgb, var(--a-accent) 4%, var(--a-bg)); }
.sa-rows > li:is([data-active="true"], [aria-current]) { background: color-mix(in srgb, var(--a-accent) 8%, var(--a-bg)); }
.sa-rows > li[aria-current]::before { content: ''; position: absolute; inset: 0 auto 0 0; width: 3px; background: var(--a-accent); }
.sa-row-main { display: grid; gap: 2px; min-width: 0; }
.sa-row-top { display: flex; align-items: center; gap: 6px; min-width: 0; min-height: 22px; }
.sa-row-who { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.sa-row-time { flex: none; margin-inline-start: auto; }
.sa-row-time > .sa-pill { height: auto; padding: 0; border: 0; background: none; font-weight: 500; }
.sa-row-time > .sa-pill:not([data-tone]) { color: var(--a-muted); }
.sa-row-top .sa-viewers { flex: none; margin: 0; }
.sa-row-link { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; text-decoration: none; }
.sa-row-link::after { content: ''; position: absolute; inset: 0; }
.sa-row-link:focus-visible { outline: none; }
.sa-row-link:focus-visible::after { outline: 2px solid var(--a-focus); outline-offset: -2px; }
.sa-rows > li[data-unread] :is(.sa-row-link, .sa-row-who) { font-weight: 700; }
.sa-rows .sa-preview { color: var(--a-muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-rows .sa-meta { margin-top: 2px; }
.sa-rows :is(.sa-tag, .sa-check) { position: relative; z-index: 1; }
/* The checkbox takes the avatar's place under the pointer, with focus, and while anything is selected. */
.sa-row-mark { display: grid; justify-items: center; align-content: start; gap: 8px; }
@media (hover: hover) {
  .sa-row-mark > * { grid-area: 1 / 1; }
  .sa-row-mark > .sa-check { display: grid; place-items: center; width: 28px; height: 28px; opacity: 0; }
  :is(.sa-rows > li:hover, .sa-rows > li:has(:checked), .sa-rows:has(:checked) > li, .sa-row-mark:focus-within) .sa-check { opacity: 1; }
  :is(.sa-rows > li:hover, .sa-rows:has(:checked) > li) .sa-row-mark:has(.sa-check) .sa-avatar, .sa-row-mark:focus-within .sa-avatar { visibility: hidden; }
}

.sa-thread-pane { container-type: inline-size; }
.sa-none { display: grid; place-items: center; height: 100%; }
.sa-convo { position: relative; display: grid; grid-template: auto minmax(0, 1fr) / minmax(0, 1fr); height: 100%; }
.sa-convo[data-dropping="true"] .sa-composer { outline: 2px dashed var(--a-focus); outline-offset: 2px; }
.sa-convo-head { display: grid; gap: 4px; padding: 10px 12px 10px 16px; border: 1px solid var(--a-border); border-radius: var(--a-radius) var(--a-radius) 0 0; background: var(--a-bg); }
.sa-convo-title { display: flex; align-items: center; gap: 4px; min-width: 0; }
.sa-convo-title h2, .sa-convo-head > h2 { flex: 1; display: flex; min-width: 0; margin: 0; font-size: 16px; font-weight: 600; line-height: 32px; }
.sa-convo-sub { position: relative; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; }
.sa-convo-sub > p { flex: 1 1 100px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-convo-head p { margin: 0; }
.sa-convo-actions { display: flex; align-items: center; gap: 6px; }
.sa .sa-convo-actions .sa-btn, .sa .sa-snooze > .sa-select { height: 32px; padding-inline: 10px; font-size: 13px; }
.sa .sa-snooze > .sa-select { padding-inline-end: 26px; font-weight: 500; background-position: calc(100% - 15px) 50%, calc(100% - 10px) 50%; }
.sa-snooze-pick { position: absolute; top: calc(100% + 6px); right: 0; z-index: 3; max-width: 100%; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px; border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-bg); box-shadow: var(--a-shadow-pop); }
.sa-convo-body { grid-area: 2 / 1; display: flex; flex-direction: column; border-top: 0; border-radius: 0 0 var(--a-radius) var(--a-radius); }
/* Laid out from the bottom, so the newest message shows first and stays in view while pictures load and the reply box grows. */
.sa-scroll { flex: 1; min-height: 0; display: flex; flex-direction: column-reverse; overflow-y: auto; }
.sa-scroll > .sa-thread { margin-bottom: auto; padding: 16px; }
.sa-convo-body > :is(.sa-suggest, .sa-composer) { margin: 0 12px 12px; }
.sa-convo > aside { grid-area: 1 / 2 / 3; width: clamp(248px, 34cqi, 320px); margin-inline-start: 8px; overflow-y: auto; }
.sa-convo > aside[hidden] { display: none; }
.sa-convo[data-narrow] > aside { grid-area: 2 / 1; width: auto; margin: 0; border-top: 0; border-radius: 0 0 var(--a-radius) var(--a-radius); }
/* Covered by the details, the thread leaves the tab order too. */
.sa-convo[data-narrow] > .sa-convo-body:has(~ aside:not([hidden])) { visibility: hidden; }

.sa-section { padding: 16px; }
.sa-section > * { margin: 0; }
.sa .sa-section > * + * { margin-top: 12px; }
.sa-section > :is(.sa-muted, a) { display: block; }
.sa-section + .sa-section { border-top: 1px solid var(--a-border); }
.sa-section > summary { display: flex; align-items: center; justify-content: space-between; cursor: pointer; list-style: none; border-radius: var(--a-r-inner); }
.sa-section > summary::-webkit-details-marker { display: none; }
.sa-section > summary h3 { font-size: 14px; font-weight: 600; line-height: 20px; }
.sa-section > summary svg { width: 16px; height: 16px; color: var(--a-muted); transition: transform 150ms cubic-bezier(0.2, 0, 0, 1); }
.sa-section:not([open]) > summary svg { transform: rotate(-90deg); }
@media (prefers-reduced-motion: reduce) { .sa-section > summary svg { transition: none; } }
.sa-queue { display: flex; align-items: center; gap: 8px; flex: none; font-size: 13px; }
.sa .sa-queue .sa-btn { height: 32px; }
.sa-kv { display: grid; grid-template-columns: max-content 1fr; gap: 6px 12px; font-size: 13px; margin: 0; }
.sa-kv dt { color: var(--a-muted); }
.sa-kv dd { margin: 0; overflow-wrap: anywhere; }
/* The details column is too narrow for two columns: each label sits above its value. */
:is(.sa-split, .sa-convo) > aside .sa-kv { grid-template-columns: minmax(0, 1fr); gap: 0; }
:is(.sa-split, .sa-convo) > aside .sa-kv dt { font-size: 12px; }
:is(.sa-split, .sa-convo) > aside .sa-kv :is(dd + dt, div + div > dt) { margin-top: 10px; }
/* The column is narrow and its labels carry domains and names: a button cuts its label with an ellipsis inside its card. */
:is(.sa-split, .sa-convo) > aside .sa-btn { display: block; max-width: 100%; line-height: 34px; overflow: hidden; text-overflow: ellipsis; text-align: start; }
:is(.sa-split, .sa-convo) > aside .sa-btn svg { vertical-align: -3px; margin-inline-end: 6px; }
:is(.sa-split, .sa-convo) > aside :is(a, .sa-who) { min-width: 0; overflow-wrap: anywhere; }
.sa a.sa-who:not(:hover) { text-decoration: none; }
.sa-details > summary { cursor: pointer; color: var(--a-muted); font-size: 13px; list-style: none; display: flex; align-items: center; gap: 6px; }
.sa-details > summary::-webkit-details-marker { display: none; }
.sa-details > summary::before { content: ''; width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); transition: transform 150ms; }
.sa-details[open] > summary::before { transform: rotate(45deg); }
.sa-details > pre { white-space: pre-wrap; word-break: break-word; margin: 8px 0 0; font-size: 12px; max-height: 160px; overflow: auto; background: var(--a-subtle); padding: 8px; border-radius: var(--a-r-inner); }

.sa-thread { display: grid; gap: 24px; padding-block: 8px; }
.sa-event { margin: 0; text-align: center; color: var(--a-muted); font-size: 12px; text-wrap: balance; }
.sa .rich { display: grid; gap: 6px; min-width: 0; }
.sa .rich > * { min-width: 0; }
.sa .rich p, .sa .rich ul, .sa .rich ol { margin: 0; }
.sa .rich ul { padding-left: 20px; list-style: disc; }
.sa .rich ol { padding-left: 20px; list-style: decimal; }
.sa .rich a { color: var(--a-accent); text-decoration: underline; text-underline-offset: 2px; }
.sa .code { display: flex; flex-direction: column; min-width: 0; border: 1px solid color-mix(in srgb, currentColor 15%, transparent); border-radius: var(--a-r-control); background: color-mix(in srgb, currentColor 6%, transparent); white-space: normal; }
.sa .code pre { margin: 0; padding: 2px 10px 8px; overflow: auto; max-height: 320px; white-space: pre; tab-size: 4; font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.sa .code pre:focus-visible { outline-offset: -2px; }
.sa .code-bar { order: -1; display: flex; justify-content: flex-end; align-items: center; gap: 8px; padding: 4px 4px 0; font-size: 12px; }
.sa .code-bar button { min-height: 24px; padding: 0 8px; border: 0; border-radius: var(--a-r-inner); background: transparent; color: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.sa .code-bar button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.sa-details .code { position: relative; margin-top: 8px; }
/* A host's own code styles would otherwise paint inside the block. */
.sa .code code { padding: 0; border: 0; border-radius: 0; background: none; color: inherit; font: inherit; }
/* In the details column the error wraps, and Copy sits in the corner instead of taking a row. */
.sa-details .code pre { padding: 8px 52px 8px 10px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
.sa-details .code-bar { position: absolute; top: 4px; right: 4px; padding: 0; }
.sa-details .code-bar [role="status"]:not(:empty) { position: absolute; right: 100%; padding-right: 6px; white-space: nowrap; }
.sa .rt-toolbar { display: flex; gap: 2px; }
.sa .rt-toolbar button { display: grid; place-items: center; width: 30px; height: 28px; border: 0; border-radius: var(--a-r-inner); background: transparent; color: var(--a-muted); cursor: pointer; }
.sa .rt-toolbar button:hover { background: var(--a-subtle); color: var(--a-fg); }
.sa .rt-toolbar svg { width: 16px; height: 16px; }
.sa-msg { display: grid; grid-template-columns: 28px 1fr; gap: 12px; }
.sa-msg-body { border-radius: var(--a-radius); padding: 14px 18px; white-space: pre-wrap; overflow-wrap: anywhere; min-width: 0; border: 1px solid var(--a-border); background: var(--a-bg); }
/* Ours carries the accent's tint, as the active row does; the subtle tone is many hosts' page colour and would vanish into it. */
.sa-msg[data-author="agent"] .sa-msg-body { position: relative; background: color-mix(in srgb, var(--a-accent) 6%, var(--a-bg)); border-color: color-mix(in srgb, var(--a-accent) 15%, var(--a-border)); }
.sa-msg[data-author="agent"] { grid-template-columns: 1fr 28px; }
.sa-msg[data-author="agent"] > :first-child { order: 2; }
.sa-msg > div { display: grid; justify-items: start; min-width: 0; }
.sa-msg[data-author="agent"] > div { justify-items: end; }
.sa-msg-body { max-width: min(100%, 65ch); }
.sa-msg[data-internal="true"] .sa-msg-body { background: var(--a-note); border: 1px dashed var(--a-note-border); }
/* After the team's own tint, which ties with it. */
.sa-msg[data-automated] .sa-msg-body { background: var(--a-bg); border-color: var(--a-border); }
/* One card, as wide while its text is being edited: not sent yet, so no tint, and a line that is not closed. */
.sa-held-card { width: min(100%, 65ch); border: 1px dashed var(--a-muted); border-radius: var(--a-radius); background: var(--a-bg); overflow: hidden; }
.sa-held-when { display: flex; flex-wrap: wrap; align-items: center; column-gap: 8px; min-height: 40px; padding: 4px 6px 4px 14px; border-bottom: 1px dashed var(--a-muted); background: var(--a-subtle); font-size: 13px; color: var(--a-muted); }
.sa-held-when strong { color: var(--a-fg); font-weight: 600; }
/* Too narrow for both, the button takes a line of its own. */
.sa-held-when > p { flex: 1 1 200px; display: flex; gap: 8px; padding: 6px 0; line-height: 18px; }
.sa-held-when > p > svg { flex: none; width: 16px; height: 16px; margin-top: 1px; }
.sa-held-when > .sa-btn { flex: none; height: 32px; margin-inline-start: auto; color: var(--a-fg); }
.sa-held-when > .sa-btn:hover { background: var(--a-bg); border-color: var(--a-border); }
.sa-held-main { display: grid; gap: 10px; justify-items: start; padding: 14px; }
.sa-msg[data-held] .sa-msg-body { max-width: 100%; padding: 0; border: 0; background: none; }
.sa-held-main > .rt-dialog { width: 100%; }
.sa-held-main > .sa-msg-files { margin-top: 0; }
.sa-msg:focus { outline: none; }
.sa-msg:focus-visible { outline: 2px solid var(--a-focus); outline-offset: 6px; border-radius: var(--a-r-inner); }
.sa-held-main > .sa-row-actions { justify-self: end; flex-wrap: wrap; }
.sa-scheduled { gap: 5px; }
.sa-scheduled svg, .sa-hold svg { flex: none; width: 14px; height: 14px; }
.sa-crossed { display: flex; gap: 6px; font-size: 13px; line-height: 18px; color: var(--a-warn); }
.sa-crossed > svg { flex: none; width: 16px; height: 16px; margin-top: 1px; }
.sa-crossed:empty { position: absolute; }
.sa-times { display: grid; gap: 8px; }
.sa-times .sa-btn { justify-content: space-between; }
.sa-times .sa-muted { font-weight: 400; }
.sa-late { color: var(--a-warn); font-size: 13px; }
.sa-late:empty { position: absolute; }
.sa-hold { display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--a-muted); }
.sa-hold:empty { position: absolute; }
.sa-msg header { font-size: 12px; color: var(--a-muted); margin-bottom: 6px; white-space: normal; }
.sa-msg-files { display: grid; justify-items: inherit; gap: 2px; margin-top: 6px; font-size: 13px; min-width: 0; overflow-wrap: anywhere; }
.sa-msg-files a { color: var(--a-accent); }
/* On the link: a percentage on the image would size the box for its full width. */
.sa-msg-files a:has(img) { max-width: min(100%, 360px); }
.sa-msg-image { display: block; max-width: 100%; max-height: 280px; height: auto; border-radius: var(--a-r-inner); border: 1px solid var(--a-border); }
.sa-msg header .sa-pill { vertical-align: middle; }
.sa-nowrap { white-space: nowrap; }
.sa-msg header strong { color: var(--a-fg); font-weight: 600; }

.sa-suggest { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 14px; border-radius: var(--a-radius); background: var(--a-subtle); border: 1px solid var(--a-border); font-size: 13px; }
.sa-suggest svg { width: 16px; height: 16px; }
.sa-suggest > svg { color: var(--a-focus); }
.sa-suggest .sa-grow { flex: 1; min-width: 200px; display: grid; gap: 2px; }
.sa-clamp { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }

.sa-composer { flex: none; background: var(--a-bg); border: 1px solid var(--a-border); border-radius: var(--a-radius); padding: 10px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; container-type: inline-size; }
.sa-composer > *, .sa .rt-composer > * { flex: 1 1 100%; min-width: 0; }
.sa-composer > .sa-seg { flex: none; }
.sa-composer:has(.rt-input:focus) { border-color: color-mix(in srgb, var(--a-focus) 60%, var(--a-border)); }
.sa-composer[data-internal="true"] { background: var(--a-note); border-color: var(--a-note-border); }
.sa-staged { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; list-style: none; font-size: 13px; }
.sa-staged li { display: flex; align-items: center; gap: 6px; max-width: 100%; padding: 2px 2px 2px 8px; border: 1px solid var(--a-border); border-radius: var(--a-r-inner); }
.sa-staged li[aria-busy="true"] { opacity: .55; }
.sa-staged img { width: 28px; height: 28px; object-fit: cover; border-radius: var(--a-r-inner); }
.sa-staged span { max-width: 24ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa .rt { display: grid; gap: 4px; min-width: 0; }
.sa .rt-input { min-height: 64px; max-height: min(400px, 32dvh); overflow-y: auto; padding: 6px 4px; line-height: 1.5; overflow-wrap: anywhere; cursor: text; outline: none; }
.sa .rt-dialog { gap: 0; border: 1px solid var(--a-border); border-radius: var(--a-r-control); background: var(--a-bg); overflow: hidden; }
.sa .rt-dialog:focus-within { outline: 2px solid var(--a-focus); outline-offset: -1px; }
.sa .rt-dialog .rt-input { min-height: 110px; padding: 10px 12px; }
.sa .rt-dialog .rt-toolbar, .sa .rt-dialog .rt-link { padding: 4px 6px; border-top: 1px solid var(--a-border); }
/* The editor's parts join the reply box, so its toolbar shares the last row with the tools and Send where they fit. */
.sa .rt-composer { display: contents; }
.sa .rt-composer > .rt-toolbar { flex: none; order: 1; }
.sa-composer > .sa-composer-foot { flex: 1 1 auto; order: 1; }
.sa-composer .rt-input { background: transparent; border: 0; padding: 6px 2px; }
.sa .rt-input[data-empty]::before { content: attr(data-placeholder); color: var(--a-muted); pointer-events: none; }
.sa .rt-input[data-empty] > :first-child:is(br, div:only-child) { display: none; }
.sa .rt-input ul { margin: 0; padding-left: 20px; list-style: disc; }
.sa .rt-input ol { margin: 0; padding-left: 20px; list-style: decimal; }
.sa .rt-input a { color: var(--a-accent); text-decoration: underline; }
.sa .rt-input pre { margin: 4px 0; padding: 8px 10px; border-radius: var(--a-r-inner); background: var(--a-subtle); white-space: pre-wrap; font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.sa .rt-link { display: flex; gap: 6px; max-width: 480px; }
.sa .rt-link input { flex: 1; min-width: 0; height: 30px; padding: 0 8px; border: 1px solid var(--a-border); border-radius: var(--a-r-inner); font-size: 13px; }
.sa .rt-link button { flex: none; height: 30px; padding: 0 10px; border: 1px solid var(--a-border); border-radius: var(--a-r-inner); background: var(--a-bg); font-size: 13px; font-weight: 600; }
.sa-canned { position: relative; }
.sa-canned-pop { position: absolute; bottom: calc(100% + 6px); left: 0; z-index: 20; width: min(420px, 80vw); display: grid; gap: 6px; padding: 8px; border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-bg); box-shadow: var(--a-shadow-pop); }
.sa-canned-pop .sa-slash { border: 0; padding: 0; }
.sa-canned-empty { margin: 0; padding: 10px; }
.sa-canned-foot { padding: 6px 10px 2px; border-top: 1px solid var(--a-border); font-size: 12px; color: var(--a-muted); }
.sa-canned-foot:hover { color: var(--a-fg); }
.sa-slash { display: grid; gap: 2px; border: 1px solid var(--a-border); border-radius: var(--a-r-control); background: var(--a-bg); padding: 4px; max-height: 260px; overflow: auto; }
.sa-slash button { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; text-align: left; border: 0; background: transparent; padding: 8px 10px; border-radius: var(--a-r-inner); }
.sa-slash button .sa-fine { grid-column: 1 / -1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-slash button[aria-selected="true"] { background: var(--a-subtle); }
.sa-composer-foot { display: flex; align-items: center; gap: 4px 8px; flex-wrap: wrap; }
/* Send and its menu read as one control; the menu's half keeps the full accent while Send is pale, so it reads as live. */
.sa-send { display: inline-flex; }
.sa-send > .sa-btn:first-child:not(:only-child) { border-start-end-radius: 0; border-end-end-radius: 0; border-inline-end: 0; }
.sa .sa-send-more { padding: 0 8px; border-start-start-radius: 0; border-end-start-radius: 0; border-inline-start: 1px solid color-mix(in srgb, var(--a-accent-fg) 30%, var(--a-accent)); }
.sa-composer-foot .sa-grow { flex: 1; min-width: 0; overflow: hidden; }
/* In a narrow thread the tools keep their icons and drop their words, and the hint goes: Send carries it as its title. */
@container (max-width: 660px) {
  .sa-composer-foot > .sa-kbd { display: none; }
  .sa-composer-foot .sa-btn:has(> .sa-label) { padding: 0 8px; }
  .sa-composer-foot .sa-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}

.sa-board { display: grid; grid-template-columns: repeat(var(--cols), minmax(180px, 1fr)); gap: 16px; }
@container (max-width: 1100px) { .sa-board { grid-auto-flow: column; grid-template-columns: none; grid-auto-columns: 220px; overflow-x: auto; } }
.sa-column { background: var(--a-subtle); border: 1px solid var(--a-border); border-radius: var(--a-radius); padding: 12px; display: grid; gap: 8px; align-content: start; min-height: 200px; }
.sa-column[data-over="true"] { outline: 2px dashed var(--a-muted); outline-offset: -2px; }
.sa-column-head { display: flex; justify-content: space-between; align-items: baseline; font-weight: 600; font-size: 13px; padding: 0 4px; }
.sa-deal { background: var(--a-bg); border: 1px solid var(--a-border); border-radius: var(--a-r-control); padding: 12px; display: grid; gap: 4px; text-align: left; width: 100%; }
.sa-deal:hover { border-color: var(--a-muted); }
.sa-deal strong { font-weight: 600; }
.sa-deal-foot { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; min-width: 0; }

.sa-dialog { margin: auto; border: 1px solid var(--a-border); border-radius: var(--a-r-dialog); padding: 0; width: min(480px, calc(100vw - 32px)); background: var(--a-bg); color: var(--a-fg); box-shadow: var(--a-shadow-dialog); }
.sa-dialog::backdrop { background: color-mix(in srgb, var(--a-fg) 45%, transparent); }
.sa-dialog form, .sa-dialog .sa-dialog-body { padding: 20px; display: grid; gap: 16px; }
.sa-dialog .sa-card { border: 0; padding: 20px; }
.sa-summary { grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: 16px; }
@container (max-width: 640px) { .sa-summary > .sa-toolbar { grid-column: 1 / -1; } }
.sa-summary h2 { font-size: 18px; font-weight: 600; }
.sa-summary .sa-avatar { width: 44px; height: 44px; font-size: 15px; }
/* A popover in the top layer: a scrolling list pane cannot clip it. Menu sets top and left when it opens. */
.sa-menu-pop { position: fixed; inset: auto; margin: 0; min-width: 260px; padding: 6px; border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-bg); color: var(--a-fg); box-shadow: var(--a-shadow-pop); }
.sa-menu-pop:popover-open { display: grid; }
.sa-menu-pop .sa-btn { justify-content: flex-start; }
.sa-menu-key { margin-inline-start: auto; padding-inline-start: 16px; }
.sa .sa-bell { position: relative; }
/* Held by its left edge, so a second digit grows away from the bell. */
.sa-bell-count { position: absolute; top: 0; left: 17px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px; background: var(--a-accent); color: var(--a-accent-fg); font-size: 11px; line-height: 16px; text-align: center; }
.sa-bell-pop { width: min(340px, calc(100vw - 32px)); max-height: 420px; overflow-y: auto; gap: 2px; }
.sa .sa-bell-item { height: auto; padding: 8px; display: grid; gap: 2px; text-align: left; white-space: normal; }
.sa-bell-pop > p { margin: 8px; }
.sa-stale { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 20; padding: 6px 12px; border-radius: var(--a-r-control); background: var(--a-fg); color: var(--a-bg); font-size: 13px; box-shadow: var(--a-shadow-pop); pointer-events: none; }
.sa-card > .sa-seg { justify-self: start; max-width: 100%; overflow-x: auto; }
.sa-closed-add { align-items: flex-end; flex-wrap: wrap; }
.sa-closed-add .sa-field { margin: 0; }
.sa-closed-add .sa-grow { min-width: 140px; }
.sa-choices { display: grid; gap: 8px; margin: 0; border: 0; padding: 0; min-width: 0; }
.sa-choices > legend { padding: 0; margin-bottom: 8px; }
.sa-indent { padding-left: 24px; }
.sa-ai-features { display: grid; gap: 8px; }
/* A box of fixed size on a line of fixed height: centred on the first line in every browser, and still there when a label wraps. */
:is(.sa-choices, .sa-ai-features) .sa-toggle { white-space: normal; align-items: flex-start; font-size: 14px; line-height: 20px; gap: 8px; }
:is(.sa-choices, .sa-ai-features) .sa-toggle input { flex: none; width: 16px; height: 16px; margin: 2px 0 0; accent-color: var(--a-accent); }
.sa-audit-entry { display: grid; gap: 2px; }
.sa-audit-entry > .sa-toolbar { row-gap: 2px; }
.sa-audit-entry + .sa-audit-entry { padding-top: 12px; border-top: 1px solid var(--a-border); }
.sa-audit-day { margin-bottom: 8px; font-size: 13px; font-weight: 600; }
/* The time leads as a column of its own; what belongs to the entry lines up behind it. */
.sa-audit-entry > .sa-toolbar > time { flex: none; width: 128px; font-variant-numeric: tabular-nums; }
.sa-audit-entry > :is(p, .sa-details) { margin-inline-start: 136px; }
.sa-audit .sa-details > div { max-width: 72ch; padding-left: 18px; }
@container (max-width: 640px) {
  .sa-audit-entry > .sa-toolbar > time { width: 100%; }
  .sa-audit-entry > :is(p, .sa-details) { margin-inline-start: 0; }
}
.sa-bell-pop > .sa-toggle { margin: 6px 8px 2px; padding-top: 8px; border-top: 1px solid var(--a-border); }
.sa-dialog h2 { margin: 0; font-size: 17px; font-weight: 600; }
.sa-dialog h3 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: var(--a-muted); }
.sa-keys { display: grid; grid-template-columns: 104px 1fr; gap: 6px 16px; margin: 0; }
.sa-keys > div { display: contents; }
.sa-keys dd { margin: 0; font-size: 13px; }
.sa-field { display: grid; gap: 6px; font-size: 13px; font-weight: 500; }
.sa-dialog-foot { display: flex; justify-content: flex-end; gap: 8px; }
/* Cancel, written first, takes the left edge; Delete and then Save close the row on the right. */
.sa-dialog-foot > :first-child:not(:only-child) { margin-inline-end: auto; }
.sa-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; }
.sa-error { color: var(--a-danger); }
.sa-readonly { padding: 12px 16px; border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-subtle); color: var(--a-muted); font-size: 13px; line-height: 1.4; }
.sa-notice { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 14px; border: 1px solid color-mix(in srgb, var(--a-danger) 30%, var(--a-border)); border-radius: var(--a-radius); background: color-mix(in srgb, var(--a-danger) 6%, var(--a-bg)); color: var(--a-danger); }
.sa-stats { grid-template-columns: repeat(auto-fit, minmax(148px, 1fr)); gap: 0; border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-bg); }
.sa-stats > .sa-card { border: 0; background: none; gap: 4px; align-content: space-between; }
.sa-page-head .sa-grow { flex: 1; }
.sa-stats dt { text-wrap: balance; }
.sa-stats dd { font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; }
.sa .sa-link { padding: 0; border: 0; background: none; color: var(--a-accent); font-size: 13px; font-weight: 500; white-space: nowrap; }
.sa :is(.sa-stats, .sa-report) a, .sa .sa-link { text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 30%, transparent); text-underline-offset: 3px; }
.sa :is(.sa-stats, .sa-report) a:hover, .sa .sa-link:hover { text-decoration-color: currentColor; }
.sa-stats a { color: var(--a-accent); }
.sa .sa-toolbar > a:has(> .sa-pill) { text-decoration: none; }
.sa .sa-toolbar > a:hover > .sa-pill { border-color: var(--a-muted); }
/* Fixed, so the same figure sits in the same place in every table down the page. */
.sa-report { table-layout: fixed; min-width: 1080px; }
.sa-report th { white-space: normal; text-wrap: balance; vertical-align: bottom; }
.sa-report th:first-child { width: 18%; }
.sa-report tbody tr { cursor: default; }
.sa-report tbody tr:hover td { background: none; }
.sa-report :is(th, td) + :is(th, td) { padding-left: 0; text-align: right; font-variant-numeric: tabular-nums; }
.sa-report.sa-missed :is(th, td):not(:last-child) { text-align: left; }
.sa-toast { position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%); background: var(--a-accent); color: var(--a-accent-fg); padding: 8px 14px; border-radius: var(--a-r-control); font-size: 13px; z-index: 50; }
/* Under the conversation's head: at the bottom it would lie on the reply box, or on "Send now". */
@supports (top: anchor(bottom)) {
  .sa-convo-head { anchor-name: --sa-convo-head; }
  .sa:has(.sa-convo-head) .sa-toast { top: calc(anchor(--sa-convo-head bottom, 12px) + 12px); bottom: auto; left: anchor(--sa-convo-head center, 50%); }
}
.sa-toast:empty { padding: 0; }
.sa-notice .sa-btn { color: var(--a-fg); }
.sa-toast:not(:empty) { animation: sa-wait 150ms ease-out; }
.sa-timeline { display: grid; gap: 12px; list-style: none; padding: 0; }
.sa-timeline:empty { display: none; }
.sa-timeline li { border-left: 2px solid var(--a-border); padding-left: 12px; }
.sa-kbd { font-size: 12px; color: var(--a-muted); white-space: nowrap; }
.sa-team { margin-left: 6px; }
.sa-deal [data-stale] { color: var(--a-warn); font-weight: 600; }
.sa .sa-title-edit { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: inherit; line-height: 32px; color: inherit; background: none; border: 0; padding: 0 4px; margin: 0 -4px; border-radius: var(--a-r-inner); text-align: left; }
.sa .sa-title-edit:hover { background: var(--a-subtle); }
/* The same box as .sa-title-edit, so the title does not move when it turns into a field. */
.sa .sa-title-input { flex: 1; min-width: 0; width: auto; height: 32px; padding: 0 4px; margin: 0 -4px; border: 0; border-radius: var(--a-r-inner); background: var(--a-bg); font: inherit; line-height: 32px; box-shadow: 0 0 0 1px var(--a-border); }
.sa-tags-edit { margin: 0; padding: 0; border: 0; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-height: 24px; }
.sa .sa-tag-chip { height: 24px; padding: 0 2px 0 9px; gap: 2px; color: var(--a-fg); }
.sa .sa-tag-chip button { display: grid; place-items: center; width: 20px; height: 20px; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--a-muted); }
.sa .sa-tag-chip button:hover { background: color-mix(in srgb, var(--a-fg) 10%, transparent); color: var(--a-fg); }
.sa .sa-tag-chip svg { width: 12px; height: 12px; }
.sa .sa-tag-add { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 9px 0 6px; border: 1px dashed var(--a-border); border-radius: 999px; background: transparent; color: var(--a-muted); font-size: 12px; font-weight: 500; }
.sa .sa-tag-add:hover { border-style: solid; color: var(--a-fg); }
.sa .sa-tag-add svg { width: 12px; height: 12px; }
.sa .sa-tag-new { width: 140px; height: 24px; padding: 0 9px; border: 1px solid var(--a-border); border-radius: 999px; background: var(--a-bg); font-size: 12px; }
.sa .sa-tag-new:focus { outline: 2px solid var(--a-focus); outline-offset: -1px; }
.sa-tag-filter { width: 160px; }
.sa-row-actions { display: flex; justify-content: flex-end; gap: 4px; }
.sa-row-actions .sa-btn { height: 32px; }
/* The row's hover already tints the background, so the buttons lift to the card colour. */
.sa-row-actions .sa-btn:hover { background: var(--a-bg); border-color: var(--a-border); }
.sa-canned-table td:last-child { width: 1%; white-space: nowrap; }
.sa-canned-table .sa-clamp { min-width: 180px; max-width: 60ch; }
/* Scrolls in a short window, so the list below it keeps some height. */
.sa-filters { max-height: max(160px, calc(100dvh - var(--sa-panes-top, 0px) - 340px)); overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fit, minmax(108px, 1fr)); gap: 8px 12px; padding: 10px 12px; border: 1px solid var(--a-border); border-radius: var(--a-radius); background: var(--a-subtle); }
.sa-filters[hidden] { display: none; }
.sa-filters-wide { grid-column: 1 / -1; }
.sa-filters-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding-top: 8px; border-top: 1px solid var(--a-border); }
.sa-filters-foot .sa-grow { flex: 1; }
.sa-filters .sa-field { gap: 2px; margin: 0; color: var(--a-muted); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; }
/* The controls inherit the label's type through ".sa select". */
.sa-filters :is(.sa-select, .sa-input) { font-size: 14px; font-weight: 400; text-transform: none; letter-spacing: normal; color: var(--a-fg); }
.sa-btn[aria-expanded="true"] { background: var(--a-subtle); }
.sa-btn > .sa-count { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--a-accent); color: var(--a-accent-fg); font-size: 11px; line-height: 18px; text-align: center; }
.sa-links { display: flex; flex-wrap: wrap; gap: 4px; }
.sa-links .sa-btn svg { width: 12px; height: 12px; }
.sa-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; }
.sa-meta .sa-viewers { margin: 0; }
.sa .sa-tag { height: 20px; padding: 0 7px; font-size: 12px; font-weight: 500; color: var(--a-muted); }
.sa button.sa-tag:hover { color: var(--a-fg); border-color: var(--a-muted); }
.sa .sa-chip[aria-pressed="true"] { background: var(--a-accent); border-color: var(--a-accent); color: var(--a-accent-fg); }
.sa-drop-hint { margin: 0; padding: 14px 8px; border: 1px dashed var(--a-border); border-radius: var(--a-radius); text-align: center; font-size: 12px; color: var(--a-muted); }
.sa-kbd kbd { font: inherit; font-size: 12px; padding: 1px 6px; border: 1px solid var(--a-border); border-bottom-width: 2px; border-radius: min(5px, var(--a-r-inner)); background: var(--a-bg); }

.sa-sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; border: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
/* Held back briefly so a fast load does not flash it; the space is kept meanwhile. */
.sa-skeleton { animation: sa-wait 0s 300ms backwards; }
@keyframes sa-wait { from { opacity: 0; } }
.sa-bone {
  display: inline-block; vertical-align: middle; flex: none; max-width: 100%; height: 1em;
  border-radius: var(--a-r-inner); background: color-mix(in srgb, var(--a-fg) 8%, var(--a-bg));
  animation: sa-pulse 1.4s cubic-bezier(0.4, 0, 0.6, 1) infinite alternate;
}
@keyframes sa-pulse { to { opacity: 0.5; } }
@media (prefers-reduced-motion: reduce) { .sa-bone { animation: none; } }
`;
