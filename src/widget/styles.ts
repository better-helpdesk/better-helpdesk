export const widgetCss = `
:host {
  --s-accent: var(--helpdesk-accent, #0c2034);
  --s-accent-hover: var(--helpdesk-accent-hover, #243b53);
  --s-accent-fg: var(--helpdesk-accent-fg, #f0f4f8);
  --s-bg: var(--helpdesk-bg, #ffffff);
  --s-fg: var(--helpdesk-fg, #0c2034);
  --s-muted: var(--helpdesk-muted, #486581);
  --s-border: var(--helpdesk-border, #d9e2ec);
  --s-subtle: var(--helpdesk-subtle, #f0f4f8);
  --s-danger: var(--helpdesk-danger, #cf1124);
  --s-on-danger: #ffffff;
  --s-focus: var(--helpdesk-focus, #f55068);
  --s-launcher-bg: var(--helpdesk-launcher-bg, var(--s-accent));
  --s-launcher-fg: var(--helpdesk-launcher-fg, var(--s-accent-fg));
  --s-head-bg: var(--helpdesk-panel-header-bg, var(--s-accent));
  --s-head-fg: var(--helpdesk-panel-header-fg, var(--s-accent-fg));
  --s-radius: var(--helpdesk-radius, 12px);
  --s-r-control: calc(var(--s-radius) - 2px);
  --s-r-inner: calc(var(--s-radius) - 4px);
  --s-r-dialog: calc(var(--s-radius) + 4px);
  --s-r-panel: calc(var(--s-radius) * 2);
  --s-r-round: calc(var(--s-radius) * 99);
  --s-r-bubble: calc(var(--s-radius) * 1.75);
  --s-r-picture: calc(var(--s-r-bubble) - 4px);
  --s-r-joint: min(4px, var(--s-r-inner));
  --s-shadow-color: color-mix(in srgb, var(--s-fg) 14%, transparent);
  --s-highlight: inset 0 1px 0 color-mix(in srgb, var(--s-fg) 4%, transparent);
  --s-shadow-pop: var(--helpdesk-shadow, var(--s-highlight), 0 8px 24px var(--s-shadow-color));
  --s-shadow-card: var(--helpdesk-shadow, 0 1px 2px color-mix(in srgb, var(--s-fg) 5%, transparent), 0 8px 20px -8px var(--s-shadow-color));
  --s-shadow-bar: var(--helpdesk-shadow, 0 -6px 24px color-mix(in srgb, var(--s-fg) 7%, transparent));
  --s-shadow-dialog: var(--helpdesk-shadow, var(--s-highlight), 0 24px 64px color-mix(in srgb, var(--s-fg) 25%, transparent));
  --s-dot-edge: 0 0 0 1px color-mix(in srgb, var(--s-fg) 45%, transparent);
  --s-offset: var(--helpdesk-offset-bottom, 20px);
  --s-fast: 120ms;
  --s-base: 200ms;
  --s-ease: cubic-bezier(0.16, 1, 0.3, 1);
  font-family: var(--helpdesk-font, system-ui, -apple-system, 'Segoe UI', sans-serif);
  font-size: 14px;
  line-height: 1.45;
  color: var(--s-fg);
  position: fixed;
  z-index: 2147483000;
  bottom: var(--s-offset);
  right: 20px;
}
* { box-sizing: border-box; }
button, input, textarea, select { font: inherit; color: inherit; }
:where(button, select, summary, [type="checkbox"], [type="radio"], label:has([type="checkbox"], [type="radio"])) { cursor: pointer; }
:where(:disabled, label:has(:disabled)) { cursor: default; }
:focus-visible { outline: 2px solid var(--s-focus); outline-offset: 2px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

.launcher {
  height: 56px; min-width: 56px; border-radius: var(--s-r-round); border: 0; padding: 0 16px;
  background: var(--s-launcher-bg); color: var(--s-launcher-fg);
  box-shadow: var(--s-shadow-pop);
  display: flex; align-items: center; justify-content: center; gap: 8px; position: relative;
  font-weight: 600; transition: transform var(--s-fast) ease;
}
.launcher:active { transform: scale(0.96); }
.launcher svg { width: 24px; height: 24px; transition: transform var(--s-base) ease; flex: none; }
.launcher[aria-expanded="true"] svg { transform: rotate(90deg); }
.agent-note { display: flex; align-items: center; gap: 8px; padding: 10px 16px; font-size: 13px; color: var(--s-fg); background: color-mix(in srgb, var(--s-accent) 8%, var(--s-bg)); border-bottom: 1px solid var(--s-border); text-decoration: none; }
.agent-note:hover .agent-note-link { text-decoration: underline; }
.agent-note-text { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.agent-note-link { flex: none; font-weight: 600; color: var(--s-accent); }
.agent-dot { position: relative; flex: none; width: 8px; height: 8px; border-radius: var(--s-r-round); background: var(--s-accent); }
.agent-dot::after { content: ''; position: absolute; inset: 0; border-radius: var(--s-r-round); background: inherit; animation: agent-ping 4s cubic-bezier(0, 0, 0.2, 1) infinite; }
.agent-dot.on-launcher { position: absolute; top: 6px; right: 6px; background: var(--s-launcher-fg); box-shadow: 0 0 0 2px var(--s-launcher-bg); }
@keyframes agent-ping { 0% { transform: scale(1); opacity: 0.6; } 40%, 100% { transform: scale(2.6); opacity: 0; } }
.rich { display: grid; gap: 6px; min-width: 0; }
.rich > * { min-width: 0; }
.rich p, .rich ul, .rich ol { margin: 0; }
.rich ul, .rich ol { padding-left: 20px; }
.rich a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.code { display: flex; flex-direction: column; min-width: 0; border: 1px solid color-mix(in srgb, currentColor 15%, transparent); border-radius: var(--s-r-inner); background: color-mix(in srgb, currentColor 6%, transparent); white-space: normal; }
.code pre { margin: 0; padding: 2px 10px 8px; overflow: auto; max-height: 240px; white-space: pre; tab-size: 4; font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.code pre:focus-visible { outline-offset: -2px; }
.code-bar { order: -1; display: flex; justify-content: flex-end; align-items: center; gap: 8px; padding: 4px 4px 0; font-size: 12px; }
.code-bar button { min-height: 24px; padding: 0 8px; border: 0; border-radius: var(--s-r-inner); background: transparent; color: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
.code-bar button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.rt-input pre { margin: 4px 0; padding: 8px 10px; border-radius: var(--s-r-inner); background: var(--s-subtle); white-space: pre-wrap; font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.badge {
  position: absolute; top: -2px; right: -2px; min-width: 20px; height: 20px;
  border-radius: var(--s-r-round); background: var(--s-danger); color: var(--s-on-danger);
  font-size: 12px; line-height: 20px; padding: 0 6px; text-align: center;
}

.panel {
  outline: none;
  position: absolute; bottom: 72px; right: 0;
  width: min(400px, calc(100vw - 40px)); height: min(660px, calc(100vh - 100px - var(--s-offset)));
  background: var(--s-bg); border: var(--helpdesk-panel-border, 0);
  border-radius: var(--s-r-panel);
  box-shadow: var(--s-shadow-dialog);
  display: flex; flex-direction: column; overflow: hidden;
  animation: panel-in var(--s-base) var(--s-ease);
}
.prompt {
  position: absolute; bottom: 72px; right: 0; width: min(320px, calc(100vw - 40px));
  max-height: calc(100dvh - 100px - var(--s-offset)); overflow-y: auto;
  display: grid; gap: 8px; justify-items: start; padding: 14px 16px;
  background: var(--s-bg); border: 1px solid var(--s-border);
  border-radius: var(--s-r-dialog); box-shadow: var(--s-shadow-pop);
  overflow-wrap: anywhere; animation: panel-in var(--s-base) var(--s-ease);
}
.prompt > .fine { margin: 0; padding-right: 32px; }
.prompt > .secondary { margin-top: 4px; }
.prompt > .icon-btn { position: absolute; top: 2px; right: 2px; color: var(--s-muted); }
.prompt > .icon-btn:focus-visible { outline-offset: -8px; }
@keyframes panel-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
.panel > .body, .panel > .form { animation: fade-in var(--s-fast) linear; }
@media (min-width: 481px) {
  .panel[data-fit] { height: auto; max-height: min(660px, calc(100vh - 100px - var(--s-offset))); }
  .panel[data-expanded] { width: min(720px, calc(100vw - 40px)); height: calc(100vh - 100px - var(--s-offset)); }
}
@media (max-width: 480px) {
  .panel { position: fixed; inset: 0; width: 100vw; height: 100dvh; border-radius: 0; border: 0; bottom: 0; }
  .launcher[aria-expanded="true"] { display: none; }
  input, textarea, select, .rt-input { font-size: 16px !important; }
  .tabs button, .secondary, .switch { min-height: 44px; }
}

.head { background: var(--s-head-bg); color: var(--s-head-fg); padding: 8px 10px 8px 16px; }
.head-row { display: flex; align-items: center; gap: 4px; }
.head-row .avatars { margin-right: 6px; }
.head-title { flex: 1; min-width: 0; font-weight: 600; font-size: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* Without a back button the title sits over the avatar, whose round edge reads further in. */
.head-title:first-child { padding-left: 4px; }
.head-title a { color: inherit; text-decoration: none; }
a.secondary { color: var(--s-fg); text-decoration: none; }
.head-title a:hover { text-decoration: underline; text-underline-offset: 3px; }
.head-title a:focus-visible { outline-offset: -2px; }
.head-title [role="status"] { margin-left: 8px; font-size: 12px; font-weight: 400; }
.subject { display: block; overflow-wrap: anywhere; }
.icon-btn {
  width: 44px; height: 44px; border: 0; border-radius: var(--s-r-inner); background: transparent; color: inherit;
  display: grid; place-items: center; flex: none;
}
.panel .icon-btn { margin-left: -8px; margin-right: -2px; }
.icon-btn:hover { background: color-mix(in srgb, currentColor 12%, transparent); }
.icon-btn svg { width: 20px; height: 20px; }
.menu .icon-btn svg { stroke-width: 3.5; }
.menu .icon-btn[aria-expanded="true"] { background: color-mix(in srgb, currentColor 12%, transparent); }
.presence { display: flex; align-items: center; gap: 10px; margin: 4px 0 10px; padding-right: 8px; font-size: 13px; opacity: 0.9; }
.avatars { display: flex; }
.presence .avatars { height: 2lh; }
.presence .avatar { width: auto; height: 100%; aspect-ratio: 1; }
.avatar {
  width: 28px; height: 28px; border-radius: var(--s-r-round); display: grid; place-items: center; flex: none;
  --s-avatar-bg: color-mix(in srgb, var(--s-fg) 12%, var(--s-subtle));
  font-size: 11px; font-weight: 700; background: var(--s-avatar-bg); color: var(--s-fg);
  border: 2px solid var(--s-head-bg);
}
.avatars .avatar + .avatar { margin-left: -8px; }

.tabs { display: flex; border-bottom: 1px solid var(--s-border); }
.tabs button {
  flex: 1; padding: 12px; background: none; border: 0; border-bottom: 2px solid transparent;
  color: var(--s-muted); font-weight: 500;
}
.tabs button[aria-selected="true"] { color: var(--s-fg); border-bottom-color: var(--s-accent); }
.unread-dot { display: inline-block; width: 8px; height: 8px; border-radius: var(--s-r-round); background: var(--s-accent); box-shadow: var(--s-dot-edge); margin-left: 6px; vertical-align: middle; }

.form { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.sent-fields { display: contents; }
.footer { border-top: 1px solid var(--s-border); padding: 16px; display: grid; gap: 8px; background: var(--s-bg); }
.composer-error { margin: 0; padding: 0 12px 10px; }
.resolve { display: flex; justify-content: flex-end; padding: 0 12px 8px; }
.resolve button { min-height: 32px; padding: 0 4px; border: 0; background: none; color: var(--s-muted); font-size: 13px; }
.resolve button:hover:not(:disabled) { color: var(--s-fg); text-decoration: underline; }
.resolve button:focus-visible { outline: 2px solid var(--s-focus); outline-offset: 2px; border-radius: min(4px, var(--s-r-inner)); }
.resolve button:disabled { cursor: default; opacity: 0.6; }
.rating { display: grid; gap: 8px; margin: 8px 12px 12px; padding: 12px; border: 1px solid var(--s-border); border-radius: var(--s-r-control); }
.rating legend { padding: 0 4px; font-size: 13px; font-weight: 600; }
.rating textarea { min-height: 56px; border-radius: var(--s-r-inner); }
.rating-buttons { display: flex; gap: 8px; }
.rating-buttons button { flex: 1; min-height: 36px; border: 1px solid var(--s-border); border-radius: var(--s-r-inner); background: var(--s-bg); color: var(--s-fg); font-size: 14px; }
.rating-buttons button:hover:not(:disabled) { border-color: var(--s-accent); }
.rating-buttons button:focus-visible { outline: 2px solid var(--s-focus); outline-offset: 2px; }
.rating:disabled { opacity: 0.6; }
.rating-thanks { padding: 0 12px 8px; }
img.avatar { object-fit: cover; padding: 0; }
.body { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.body > *, .sent-fields > * { flex-shrink: 0; }
.sent-fields > p, .footer > p { margin: 0; }
.types { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.type {
  display: grid; align-content: start; gap: 4px;
  text-align: left; padding: 12px; border: 1px solid var(--s-border);
  border-radius: var(--s-r-control); background: var(--s-subtle);
  transition: border-color var(--s-fast) ease, background-color var(--s-fast) ease;
}
.type:hover { border-color: color-mix(in srgb, var(--s-accent) 30%, var(--s-border)); background: color-mix(in srgb, var(--s-accent) 6%, var(--s-subtle)); }
.item:hover { background: var(--s-subtle); }
.type:active, .item:active { background: color-mix(in srgb, var(--s-fg) 8%, var(--s-subtle)); }
.type strong { font-weight: 600; }
.type small { color: var(--s-muted); font-size: 12px; line-height: 1.4; }

.field { display: grid; gap: 6px; font-size: 13px; font-weight: 500; }
.field .hint { color: var(--s-muted); font-weight: 400; }
.choices { border: 0; margin: 0; padding: 0; min-width: 0; }
.choices legend { padding: 0; }
.choice { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 40px; margin-top: 6px; padding: 8px 12px; text-align: left; font: inherit; font-weight: 400; color: inherit; background: var(--s-subtle); border: 1px solid transparent; border-radius: var(--s-r-dialog); cursor: pointer; }
.choice input { appearance: none; margin: 0; flex: none; width: 16px; height: 16px; border: 1.5px solid var(--s-muted); border-radius: var(--s-r-round); background: var(--s-bg); }
.choice input:checked { border: 5px solid var(--s-accent); }
.choice input:focus { outline: none; border-color: var(--s-muted); }
.choice input:checked:focus { border-color: var(--s-accent); }
.choice:hover { border-color: var(--s-border); }
.choice:has(input:checked) { background: color-mix(in srgb, var(--s-accent) 6%, var(--s-bg)); border-color: var(--s-accent); font-weight: 600; }
@media (max-width: 480px) { .choice { min-height: 44px; } }
.choice:has(input:focus-visible) { outline: 2px solid var(--s-accent); outline-offset: 2px; }
input[type="text"], input[type="email"], textarea, select {
  width: 100%; padding: 9px 13px; border: 1px solid var(--s-border);
  border-radius: var(--s-r-dialog); background: var(--s-bg); color: var(--s-fg); font-size: 14px;
}
select { appearance: none; background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%); background-position: calc(100% - 16px) 50%, calc(100% - 11px) 50%; background-size: 5px 5px; background-repeat: no-repeat; padding-right: 30px; }
textarea { min-height: 88px; resize: none; }
.rt { position: relative; display: grid; min-width: 0; }
.rt-input {
  width: 100%; min-height: 88px; max-height: 240px; overflow-y: auto; padding: 14px 16px 4px; color: var(--s-fg);
  font-size: 14px; line-height: 1.5; font-weight: 400; overflow-wrap: anywhere; cursor: text;
}
.rt-input:focus { outline: none; }
.rt-input[data-empty]::before { content: attr(data-placeholder); color: var(--s-muted); pointer-events: none; }
.rt-input[data-empty] > :first-child:is(br, div:only-child) { display: none; }
.rt-input ul, .rt-input ol { margin: 0; padding-left: 20px; }
.rt-input a { color: var(--s-accent); text-decoration: underline; }
input:focus, textarea:focus, select:focus { outline: 2px solid var(--s-focus); outline-offset: 0; border-color: transparent; }
.switch { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; font-size: 13px; color: var(--s-fg); cursor: pointer; }
.switch input { appearance: none; flex: none; position: relative; width: 36px; height: 20px; margin: 0; border-radius: var(--s-r-round); background: var(--s-border); cursor: pointer; transition: background-color var(--s-fast); }
.switch input::before { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: var(--s-r-round); background: var(--s-bg); box-shadow: 0 1px 2px var(--s-shadow-color); transition: transform var(--s-fast); }
.switch input:checked { background: var(--s-accent); }
.switch input:checked::before { transform: translateX(16px); }
.switch input:focus { outline: none; }
.switch input:focus-visible { outline: 2px solid var(--s-focus); outline-offset: 2px; }
.check { display: flex; align-items: flex-start; gap: 10px; font-size: 13px; color: var(--s-fg); cursor: pointer; }
.check input { appearance: none; width: 18px; height: 18px; border: 1.5px solid var(--s-muted); border-radius: min(5px, var(--s-r-inner)); margin: 1px 0 0; flex: none; display: grid; place-items: center; background: var(--s-bg); }
.check input:checked { background: var(--s-accent); border-color: var(--s-accent); }
.check input:checked::after { content: ''; width: 5px; height: 9px; border: solid var(--s-accent-fg); border-width: 0 2px 2px 0; transform: rotate(45deg) translate(-1px, -1px); }

.primary {
  height: 42px; padding: 0 16px; border: 0; border-radius: var(--s-r-inner);
  background: var(--s-accent); color: var(--s-accent-fg); font-weight: 600;
}
.primary:hover { background: var(--s-accent-hover); }
.primary, .secondary, .send { transition: transform 80ms ease-out; }
.primary:active:not(:disabled), .secondary:active, .send:active:not(:disabled) { transform: scale(0.97); }
@media (prefers-reduced-motion: reduce) { .primary, .secondary, .send { transition: none; } }
.primary:disabled { background: var(--s-subtle); color: var(--s-muted); cursor: default; }
.secondary {
  height: 36px; padding: 0 12px; border: 1px solid var(--s-border); border-radius: var(--s-r-inner);
  background: var(--s-bg); display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500;
}
.secondary:hover { background: var(--s-subtle); }
.secondary svg { width: 16px; height: 16px; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.muted { color: var(--s-muted); font-size: 13px; }
.fine { color: var(--s-muted); font-size: 12px; }
.fine a { color: inherit; }
.your-turn { color: var(--s-fg); font-weight: 600; }
.your-turn::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 5px; border-radius: var(--s-r-round); background: var(--s-accent); vertical-align: 1px; }
.strip { padding: 8px 12px; border-radius: var(--s-r-inner); background: var(--s-subtle); color: var(--s-muted); font-size: 13px; }
.strip[data-your-turn] { color: var(--s-fg); font-weight: 600; }
.strip[data-your-turn]::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: var(--s-r-round); background: var(--s-accent); vertical-align: 1px; }
.error { color: var(--s-danger); font-size: 13px; }

.box { border: 1px solid var(--s-border); border-radius: var(--s-r-dialog); background: var(--s-subtle); }
.box > summary { list-style: none; cursor: pointer; padding: 10px 13px; display: flex; gap: 8px; align-items: center; font-size: 13px; }
.box > summary::-webkit-details-marker { display: none; }
.box > summary .muted { margin-left: auto; }
.box-body { padding: 0 12px 12px; display: grid; gap: 8px; }
/* Sits at the bottom of the form body, right above the footer. */
.box.context { margin-top: auto; }
.help { overflow: hidden; }
.help-heading { display: block; padding: 8px 12px 4px; font-size: 12px; color: var(--s-muted); }
.help ul { list-style: none; margin: 0; padding: 0 0 4px; }
.help a { display: grid; gap: 1px; padding: 6px 12px; text-decoration: none; color: inherit; }
.help a:hover { background: color-mix(in srgb, var(--s-accent) 5%, transparent); }
.help-title { color: var(--s-accent); font-weight: 600; font-size: 13px; }
.help-excerpt { color: var(--s-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.context-value { word-break: break-all; color: var(--s-muted); }

.thumbs { display: flex; gap: 8px; flex-wrap: wrap; }
.thumb { position: relative; width: 72px; height: 72px; border: 1px solid var(--s-border); border-radius: var(--s-r-inner); overflow: hidden; }
.thumb img { width: 100%; height: 100%; object-fit: cover; }
.thumb span { display: grid; place-items: center; height: 100%; font-size: 11px; padding: 4px; text-align: center; word-break: break-all; }
.thumb button { position: absolute; top: 3px; right: 3px; width: 22px; height: 22px; border: 0; border-radius: var(--s-r-inner); background: color-mix(in srgb, var(--s-fg) 65%, transparent); color: var(--s-bg); font-size: 12px; }

.list { display: grid; gap: 8px; }
.item {
  text-align: left; width: 100%; padding: 12px; border: 1px solid var(--s-border);
  border-radius: var(--s-r-control); background: var(--s-bg); display: grid; gap: 3px; min-width: 0; overflow: hidden;
  transition: background-color var(--s-fast) ease;
}
.item.your-turn-card { position: relative; }
.item.your-turn-card::before { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 0 min(2px, var(--s-r-inner)) min(2px, var(--s-r-inner)) 0; background: var(--s-accent); }
.item > * { min-width: 0; }
.item-top { display: flex; gap: 8px; align-items: baseline; }
.item-top .fine { flex: none; }
.item-top strong { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.item .preview { color: var(--s-muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.item.unread strong::after { content: ''; display: inline-block; width: 8px; height: 8px; border-radius: var(--s-r-round); background: var(--s-accent); box-shadow: var(--s-dot-edge); margin-left: 6px; vertical-align: middle; }

.notice { border-radius: var(--s-r-control); padding: 12px; background: var(--s-subtle); font-size: 13px; display: grid; gap: 4px; }
.notice strong { font-weight: 600; }
.notice .book { margin-top: 4px; }
.notice a { color: var(--s-accent); font-weight: 600; }
/* Capped, so a long one scrolls in place and leaves the message box and Send in view. */
.team-notice { display: flex; gap: 10px; max-height: min(180px, 24dvh); overflow-y: auto; padding: 12px 14px; border-radius: var(--s-r-dialog); background: var(--s-subtle); font-size: 13px; overflow-wrap: anywhere; }
/* Where the message box scrolls with the form, a low window leaves it less room. */
@media (min-width: 481px) { .form:not(:has(.footer[data-pinned])) .team-notice { max-height: clamp(72px, 100dvh - 576px, 180px); } }
.team-notice > svg { flex: none; width: 18px; height: 18px; margin-top: 1px; color: var(--s-muted); }
.team-notice > div { flex: 1; min-width: 0; display: grid; gap: 4px; }
.team-notice strong { font-weight: 600; }
.notice-danger .secondary { color: var(--s-fg); }
.notice-danger { background: color-mix(in srgb, var(--s-danger) 8%, var(--s-bg)); color: var(--s-danger); justify-items: start; gap: 8px; }
.verify { display: grid; gap: 10px; }
.verify p, .reach p { margin: 0; overflow-wrap: anywhere; }
.verify-code { display: flex; gap: 8px; }
.verify-code input { flex: 1; min-width: 0; letter-spacing: 0.2em; font-variant-numeric: tabular-nums; }
.verify-links { display: flex; flex-wrap: wrap; gap: 4px 16px; }
.verify-actions { display: flex; justify-content: space-between; gap: 8px; }
.verify-actions .secondary { height: 42px; }
.verified { display: grid; gap: 12px; padding: 8px 16px; border-bottom: 1px solid var(--s-border); font-size: 13px; }
.verified-row { display: flex; align-items: center; gap: 8px; }
.verified-row svg { flex: none; width: 16px; height: 16px; color: var(--s-muted); }
.verified-row span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.verified-row .link { flex: none; }
.reach { display: grid; gap: 10px; min-width: 0; margin: 0; padding: 0; border: 0; }
.reach legend { padding: 0; font-size: 14px; font-weight: 600; }
/* The message keeps its place while the address is asked for, but gives way to it. */
.footer:has(.reach) .rt-input { min-height: 48px; max-height: 72px; }
@media (max-width: 480px) { .verify .link, .verified .link { min-height: 44px; } }
.msgs { display: flex; flex-direction: column; gap: 12px; }
.msgs > .verify { padding: 12px 16px; border: 1px solid var(--s-border); border-radius: var(--s-r-bubble); }
.msgs > .day { align-self: center; padding: 4px 0; font-size: 12px; color: var(--s-muted); }
.msgs > .notice { align-self: flex-start; max-width: 80%; padding: 12px 16px; border-radius: var(--s-r-bubble); font-size: inherit; }
.msg-row { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.msg-row.mine { align-items: flex-end; }
.msg-row[data-above] { margin-top: -9px; }
.msg { max-width: 80%; padding: 10px 16px; border-radius: var(--s-r-bubble); white-space: pre-wrap; overflow-wrap: anywhere; scroll-margin: 24px; }
.msg-row.mine .msg { background: var(--s-accent); color: var(--s-accent-fg); }
.msg-row.theirs .msg { background: var(--s-subtle); }
/* Bubbles that belong together square off where they meet, on their sender's side. */
.mine[data-above] .msg { border-top-right-radius: var(--s-r-joint); }
.mine[data-below] .msg { border-bottom-right-radius: var(--s-r-joint); }
.theirs[data-above] .msg { border-top-left-radius: var(--s-r-joint); }
.theirs[data-below] .msg { border-bottom-left-radius: var(--s-r-joint); }
.msg[data-hit] { outline: 2px solid var(--s-fg); outline-offset: 2px; }
.msg mark { background: var(--s-accent); color: var(--s-accent-fg); border-radius: min(2px, var(--s-r-inner)); }
.mine .msg mark { background: var(--s-accent-fg); color: var(--s-accent); }
.msg-meta { padding: 0 4px; font-size: 12px; color: var(--s-muted); }
.msg-files { font-size: 13px; }
.rich + .msg-files { margin-top: 6px; }
.captcha { min-height: 65px; max-width: 100%; overflow-x: auto; }
.msg-files a, .msg-files span { display: block; padding: 2px 0; }
.msg-files a { color: var(--s-accent); }
.msg-row.mine .msg-files a { color: inherit; text-decoration: underline; }
.msg-image { display: block; max-width: 100%; max-height: 220px; height: auto; border-radius: var(--s-r-inner); }
/* A picture on its own fills its bubble, but for a thin frame. */
.msg:not(:has(> .rich)):has(.msg-image) { padding: 4px; }
.msg:not(:has(> .rich)) .msg-image { border-radius: var(--s-r-picture); }
.msg:not(:has(> .rich)):has(.msg-image) a { padding: 0; }
.msg:not(:has(> .rich)):has(.msg-image) :is(a, span):not(:has(img)) { padding: 6px 12px; }

.composer { position: relative; padding: 4px 12px 12px; background: var(--s-bg); box-shadow: 0 -10px 10px var(--s-bg); }
.footer .primary, .reach .secondary, .invitation > .primary, .verify :is(.primary, .secondary) { border-radius: var(--s-r-dialog); }
.footer[data-pinned] { position: relative; border-top: 0; padding: 4px 16px 16px; box-shadow: 0 -10px 10px var(--s-bg); }
.footer[data-chat] { padding: 4px 12px 12px; }
.footer[data-chat] > p { margin: 0 4px; }
/* One box: the text on top, what goes with it and Send along its floor. */
.composer-box { position: relative; border: 1px solid var(--s-border); border-radius: var(--s-r-bubble); background: var(--s-bg); box-shadow: var(--s-shadow-card); font-weight: 400; }
.composer-box:has(.rt-input:focus) { outline: 2px solid var(--s-focus); outline-offset: -1px; border-color: transparent; }
.composer-box .thumbs { max-height: 168px; margin: 12px 12px 0; overflow-y: auto; }
.composer-bar { display: flex; align-items: center; gap: 2px; padding: 4px 8px 8px; }
.composer-bar .icon-btn { width: 36px; height: 36px; margin: 0; border-radius: var(--s-r-round); color: var(--s-muted); }
.composer-bar .icon-btn:hover, .composer-bar .icon-btn[aria-expanded="true"] { background: var(--s-subtle); color: var(--s-fg); }
.composer-bar .fine { flex: 1; text-align: right; padding-right: 6px; }
.composer-bar .send { margin-left: auto; }
@media (max-width: 480px) { .composer-bar .send, .composer-bar .icon-btn { width: 44px; height: 44px; } }
.emoji-pop { position: absolute; left: 0; bottom: calc(100% - 8px); width: min(376px, 100%); height: min(320px, calc(100dvh - 300px)); display: flex; flex-direction: column; background: var(--s-bg); border: 1px solid var(--s-border); border-radius: var(--s-r-dialog); box-shadow: var(--s-shadow-pop); overflow: hidden; z-index: 2; }
.body .emoji-pop { bottom: auto; top: calc(100% - 8px); }
.emoji-pop .search { flex: none; height: 48px; padding: 0 16px; border: 0; border-bottom: 1px solid var(--s-border); border-radius: 0; }
.emoji-pop .search:focus-within { outline: none; border-color: var(--s-focus); }
.emoji-pop input::-webkit-search-cancel-button { display: none; }
.emoji-list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 8px; }
.emoji-list > .fine { display: block; padding: 8px; }
.emoji-group { display: block; padding: 8px 8px 4px; font-size: 12px; font-weight: 600; color: var(--s-muted); }
.emoji-grid { display: grid; grid-template-columns: repeat(8, 1fr); }
.emoji-grid button { height: 44px; padding: 0; border: 0; border-radius: var(--s-r-inner); background: transparent; font: 24px/1 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif; cursor: pointer; }
.emoji-grid button:hover { background: var(--s-subtle); }
.emoji-grid button:focus-visible { outline-offset: -2px; }
.rt-pop { --tool: 32px; --w: calc(5 * var(--tool) + 20px); position: absolute; left: clamp(0px, var(--x), calc(100% - var(--w))); bottom: calc(100% - var(--from) + 8px); width: var(--w); padding: 5px; background: var(--s-bg); border: 1px solid var(--s-border); border-radius: var(--s-r-dialog); box-shadow: var(--s-shadow-pop); z-index: 2; }
.rt-pop:has(input) { --w: min(320px, 100%); }
.rt-pop button { height: var(--tool); border: 0; border-radius: var(--s-r-control); background: transparent; color: var(--s-fg); cursor: pointer; }
.rt-pop button:hover { background: var(--s-subtle); }
.rt-pop button:focus-visible { outline: 2px solid var(--s-focus); outline-offset: 0; }
.rt-toolbar { display: flex; gap: 2px; }
.rt-toolbar button { display: grid; place-items: center; width: var(--tool); }
.rt-toolbar svg { width: 16px; height: 16px; }
.rt-link { display: flex; gap: 6px; }
.rt-link input { flex: 1; min-width: 0; height: var(--tool); padding: 0 10px; border: 1px solid var(--s-border); border-radius: var(--s-r-control); background: var(--s-bg); color: var(--s-fg); font-size: 13px; }
.rt-link button { flex: none; padding: 0 10px; font-size: 13px; font-weight: 600; }
@media (max-width: 480px) { .rt-pop { --tool: 44px; } .rt-toolbar svg { width: 18px; height: 18px; } }
/* A touch screen shows its own copy and paste menu above the selection. */
@media (pointer: coarse) { .rt-pop { bottom: auto; top: calc(var(--to) + 8px); } }
.composer[data-dropping="true"] .composer-box, .form[data-dropping="true"] { outline: 2px dashed var(--s-accent); outline-offset: -4px; }
.thumb[aria-busy="true"] { opacity: .55; }
.rt-reply .rt-input { min-height: 40px; max-height: 160px; }
.send { width: 36px; height: 36px; border-radius: var(--s-r-round); border: 0; background: var(--s-accent); color: var(--s-accent-fg); display: grid; place-items: center; flex: none; }
.send:disabled { background: var(--s-subtle); color: var(--s-muted); }
.send svg { width: 18px; height: 18px; }
.menu { position: relative; }
.menu-pop { position: absolute; right: 0; top: 44px; min-width: 240px; width: max-content; background: var(--s-bg); color: var(--s-fg); border: 1px solid var(--s-border); border-radius: var(--s-r-dialog); padding: 6px; box-shadow: var(--s-shadow-pop); z-index: 2; }
.menu-pop > button { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 44px; padding: 0 12px; border: 0; border-radius: var(--s-r-control); background: transparent; color: inherit; text-align: left; white-space: nowrap; }
.menu-pop > button:hover { background: var(--s-subtle); }
.menu-pop > button svg { width: 18px; height: 18px; flex: none; }
.menu-pop > .switch, .menu-pop > .error { margin: 0; padding: 8px 12px; font-size: inherit; }
.menu-pop > .switch { gap: 16px; min-height: 44px; white-space: nowrap; }
.menu-pop > button + .switch { border-top: 1px solid var(--s-border); }
.find { display: flex; align-items: center; gap: 2px; padding: 8px 8px 8px 12px; border-bottom: 1px solid var(--s-border); }
.find .search { flex: 1; min-width: 0; }
.find .search .fine { flex: none; }
.find input::-webkit-search-cancel-button { display: none; }
.find .icon-btn { width: 36px; height: 36px; margin: 0; color: var(--s-muted); }
.find .icon-btn:disabled { opacity: .4; }
@media (max-width: 480px) { .find .icon-btn { width: 44px; height: 44px; } }

.redact { position: fixed; inset: 0; background: rgb(0 0 0 / 0.7); display: grid; place-items: center; padding: 20px; }
.redact-inner { background: var(--s-bg); border-radius: var(--s-r-dialog); padding: 16px; display: grid; gap: 10px; max-width: 95vw; max-height: 95vh; }
.redact canvas { max-width: calc(95vw - 32px); max-height: calc(95vh - 140px); cursor: crosshair; border: 1px solid var(--s-border); }

@media (prefers-reduced-motion: reduce) {
  :host { --s-fast: 0ms; --s-base: 0ms; }
  .panel, .prompt { animation: fade-in 120ms linear; }
  .agent-dot::after { animation: none; opacity: 0; }
}

/* Dark follows the OS only when the host asks for it with theme="auto"; a
   host that themes through the variables stays in control otherwise. */
@media (prefers-color-scheme: dark) {
  :host([theme="auto"]) {
    --s-bg: var(--helpdesk-bg, #102a43);
    --s-fg: var(--helpdesk-fg, #f0f4f8);
    --s-muted: var(--helpdesk-muted, #bcccdc);
    --s-border: var(--helpdesk-border, #334e68);
    --s-subtle: var(--helpdesk-subtle, #243b53);
    --s-accent: var(--helpdesk-accent, #f0f4f8);
    --s-accent-hover: var(--helpdesk-accent-hover, #d9e2ec);
    --s-accent-fg: var(--helpdesk-accent-fg, #0c2034);
    --s-head-bg: var(--helpdesk-panel-header-bg, #243b53);
    --s-head-fg: var(--helpdesk-panel-header-fg, #f0f4f8);
  }
}
.head[data-hero] { position: absolute; top: 0; right: 0; z-index: 1; padding: 22px 16px 0 0; background: none; }
/* Close stays while the hero scrolls away, so it brings the header's colour with it. */
.head[data-hero] .icon-btn { --tint: 10%; margin: 0; padding: 4px; border-radius: var(--s-r-round); background: linear-gradient(color-mix(in srgb, currentColor var(--tint), transparent) 0 0), var(--s-head-bg); background-clip: content-box; }
.head[data-hero] .icon-btn:hover { --tint: 20%; }
.home { padding: 0; gap: 0; overscroll-behavior: none; scrollbar-width: none; }
.hero { position: relative; isolation: isolate; display: grid; gap: 10px; padding: 24px 29px 196px; color: var(--s-head-fg); }
/* A mask fades whatever the host sets as the header background, a gradient included. */
.hero::before {
  content: ''; position: absolute; inset: 0; z-index: -1;
  background: radial-gradient(130% 100% at 100% 0%, color-mix(in srgb, var(--s-accent) 20%, transparent), transparent 62%), var(--s-head-bg);
  mask-image: linear-gradient(to top,
    transparent, color-mix(in srgb, currentColor 8%, transparent) 34px, color-mix(in srgb, currentColor 32%, transparent) 78px,
    color-mix(in srgb, currentColor 70%, transparent) 130px, currentColor 184px);
}
.hero p { margin: 0; }
.hero .avatars { margin: 0 0 16px -2px; }
.hero .avatar { width: 40px; height: 40px; font-size: 13px; }
.hero .avatars .avatar + .avatar { margin-left: -10px; }
.hero-title { display: grid; font-size: 26px; line-height: 1.2; font-weight: 600; letter-spacing: -0.015em; text-wrap: balance; overflow-wrap: anywhere; }
.hero-title span { color: color-mix(in srgb, currentColor 72%, transparent); }
.hero-title:first-child span { padding-right: 40px; }
.hero-title strong { font-weight: inherit; }
.hero-promise { text-wrap: pretty; }
.cards { position: relative; display: grid; gap: 10px; margin-top: -176px; padding: 0 12px 16px; }
.cards > * { min-width: 0; animation: card-in var(--s-base) var(--s-ease) backwards; }
.cards > :nth-child(2) { animation-delay: calc(var(--s-fast) / 3); }
.cards > :nth-child(n + 3) { animation-delay: calc(var(--s-fast) / 1.5); }
@keyframes card-in { from { opacity: 0; transform: translateY(8px); } }
.card, .cards :is(.agent-note, .team-notice) { border: 1px solid var(--s-border); border-radius: var(--s-radius); background: var(--s-bg); box-shadow: var(--s-shadow-card); overflow: hidden; }
.cards .agent-note { padding: 12px 16px; }
.cards .team-notice { padding: 14px 16px; overflow-y: auto; }
.cards .agent-note-link { color: inherit; }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 16px 6px; }
.card-label { margin: 0; font-size: 13px; font-weight: 600; color: var(--s-muted); }
.entry { width: 100%; display: flex; align-items: center; gap: 12px; padding: 10px 16px; border: 0; background: none; text-align: left; transition: background-color var(--s-fast) ease; }
.entry:hover { background: var(--s-subtle); }
.entry:active { background: color-mix(in srgb, var(--s-fg) 8%, var(--s-subtle)); }
.entry:focus-visible, .card-head .link:focus-visible { outline-offset: -2px; }
.entry-text { flex: 1; min-width: 0; display: grid; }
.entry-text > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.entry-text strong { font-weight: 500; }
.entry-text span { font-size: 13px; color: var(--s-muted); }
.entry.unread strong { font-weight: 600; }
.entry-icon { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--s-r-round); background: var(--s-subtle); color: var(--s-muted); }
.entry-icon svg { width: 16px; height: 16px; }
.entry:hover .entry-icon { background: color-mix(in srgb, var(--s-fg) 6%, var(--s-subtle)); }
.entry-side { align-self: stretch; flex: none; display: grid; align-content: space-between; justify-items: end; padding: 1px 0 6px; font-size: 12px; color: var(--s-muted); font-variant-numeric: tabular-nums; }
.entry-go { display: grid; place-items: center; flex: none; width: 36px; height: 36px; border-radius: var(--s-r-round); color: var(--s-muted); }
.entry-go svg { width: 18px; height: 18px; transition: transform var(--s-base) var(--s-ease); }
.entry:hover .entry-go svg { transform: translateX(2px); }
.entry + .entry, .recent li + li { border-top: 1px solid var(--s-border); }
.write { padding-block: 14px; }
.write strong { font-size: 15px; font-weight: 600; }
.write .entry-text span { white-space: normal; text-wrap: pretty; }
.write .entry-go { background: var(--s-accent); color: var(--s-accent-fg); }
.write:hover .entry-go { background: var(--s-accent-hover); }
.searches { display: grid; gap: 8px; padding: 6px 4px 0; }
/* In the text colour: an accent bright enough for a button can be unreadable as text. */
.link { border: 0; background: none; padding: 0; font-size: 13px; font-weight: 500; text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 35%, transparent); text-underline-offset: 3px; }
.link:hover { text-decoration-color: currentColor; }
.search { display: flex; align-items: center; gap: 10px; height: 42px; padding: 0 12px; border: 1px solid var(--s-border); border-radius: var(--s-r-inner); background: var(--s-bg); }
.search:focus-within { outline: 2px solid var(--s-focus); outline-offset: -1px; border-color: transparent; }
.search:focus-within svg { color: var(--s-fg); }
.search svg { width: 16px; height: 16px; flex: none; color: var(--s-muted); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; padding: 0; }
.search.card { height: 48px; padding: 0 16px; border-radius: var(--s-radius); }
/* On Home the field lies on the header, which often has the focus colour; the header's text colour shows on it in any theme. */
.search.card:focus-within { box-shadow: 0 0 0 3px var(--s-head-fg); }
.recent { list-style: none; margin: 0; padding: 0; }
.recent .unread-dot { margin-left: 0; }
.chips { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.chips button { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border: 1px solid var(--s-border); border-radius: var(--s-r-inner); background: var(--s-bg); font-size: 12px; }
.chips button:hover { background: var(--s-subtle); }
.chips svg { width: 12px; height: 12px; color: var(--s-muted); }
.results { list-style: none; margin: 0 -8px; padding: 0; display: grid; }
.results a { display: grid; gap: 2px; padding: 8px; border-radius: var(--s-r-inner); text-decoration: none; color: inherit; }
.results a:hover { background: var(--s-subtle); }
.results .help-title { display: inline-flex; align-items: center; gap: 6px; }
.results .help-title svg { width: 12px; height: 12px; flex: none; }
.results .help-excerpt { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.empty { flex: 1; display: grid; place-items: center; align-content: center; gap: 6px; text-align: center; padding: 24px 16px; }
.empty > svg { width: 24px; height: 24px; color: var(--s-muted); }
.empty > .secondary { margin-top: 10px; }
.empty:focus, .invitation > strong:focus { outline: none; }
.invitation > strong { font-size: 16px; overflow-wrap: anywhere; }
.invitation > p { margin: 0; }
.invitation > .primary { min-height: 44px; }
.list-actions { display: flex; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--s-border); }
.list-actions button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 40px; }
.list-actions svg { width: 16px; height: 16px; }
.kind { display: grid; place-items: center; width: 22px; height: 22px; flex: none; align-self: center; border-radius: var(--s-r-inner); background: var(--s-subtle); color: var(--s-muted); }
.kind svg { width: 13px; height: 13px; }
.nav { display: flex; border-top: 1px solid var(--s-border); background: var(--s-bg); }
.nav, .list-actions { position: relative; box-shadow: var(--s-shadow-bar); }
.list-actions + .nav { box-shadow: none; }
.nav button { flex: 1; display: grid; justify-items: center; gap: 6px; padding: 16px 4px 14px; border: 0; background: none; color: var(--s-muted); font-size: 11px; font-weight: 500; }
.nav button + button { border-left: 1px solid var(--s-border); }
.nav button:hover { background: var(--s-subtle); }
.nav button[aria-current="page"] { color: var(--s-fg); font-weight: 600; }
.nav-icon { position: relative; display: grid; }
.nav-icon svg { width: 22px; height: 22px; }
/* The edge keeps a pale accent visible on the background, as on the unread dots. */
.nav button[aria-current="page"] svg { color: var(--s-accent); fill: currentColor; filter: drop-shadow(0 0 0.5px color-mix(in srgb, var(--s-fg) 60%, transparent)); }
.nav button[aria-current="page"] .mark { stroke: var(--s-accent-fg); }
.nav-dot { position: absolute; top: -3px; right: -4px; width: 8px; height: 8px; border-radius: var(--s-r-round); background: var(--s-accent); box-shadow: var(--s-dot-edge); }
.typing { align-self: flex-start; color: var(--s-muted); font-size: 12px; }
.typing::first-letter { text-transform: uppercase; }
@media (max-width: 480px) { .chips button { min-height: 44px; } .card-head .link { min-height: 44px; margin-block: -10px; } }
.type-choice { border: 0; margin: 0; padding: 0; min-width: 0; }
.type-choice legend { padding: 0; margin-bottom: 6px; }
.segmented { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 4px; padding: 5px; border: 1px solid var(--s-border); border-radius: var(--s-r-dialog); background: var(--s-subtle); }
.segmented label { position: relative; display: grid; place-items: center; min-height: 28px; padding: 0 8px; border-radius: var(--s-r-control); font-size: 13px; font-weight: 500; color: var(--s-muted); cursor: pointer; text-align: center; }
.segmented label:has(input:checked) { background: var(--s-bg); color: var(--s-fg); font-weight: 600; box-shadow: 0 1px 2px var(--s-shadow-color); }
.segmented label:has(input:focus-visible) { outline: 2px solid var(--s-focus); outline-offset: 1px; }
.segmented input { position: absolute; opacity: 0; pointer-events: none; }
@media (max-width: 480px) { .segmented label { min-height: 44px; } }
`;

/** `<helpdesk-conversations>`: the same panel, in the page's flow instead of floating. */
export const inlineCss = `
:host { position: static; display: block; z-index: auto; }
.panel[data-inline] {
  position: static; width: 100%; height: var(--helpdesk-page-height, 640px); max-height: none;
  border-radius: var(--s-radius); border: var(--helpdesk-panel-border, 1px solid var(--s-border));
  box-shadow: none; animation: none;
}
.panel[data-inline] .invitation > * { max-width: 420px; }
`;
