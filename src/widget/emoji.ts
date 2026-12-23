import type { Translate } from '../ui/i18n';

/** Columns of the grid. Every group fills its rows, so a step down lands right below. */
export const EMOJI_COLUMNS = 8;

const LISTS = {
  smileys:
    '😀 😃 😄 😁 😆 😅 😂 🤣 🙂 🙃 😉 😊 😇 🥰 😍 😘 😋 😜 🤗 🤔 😐 😑 😶 😏 🙄 😬 😔 😴 😷 🤯 😎 🤓 😕 😮 🥺 😢 😭 😱 😤 😡',
  people:
    '👍 👎 👌 ✌️ 🤞 👋 🙏 👏 🙌 💪 🤝 ✋ 👉 👈 👆 👇 👀 🤷 🤦 🙋 👨‍💻 👩‍💻 👥 🤖',
  symbols: '❤️ 💙 💚 💔 💯 ✨ ⭐ 🔥 ✅ ❌ ⚠️ 🚫 ❓ ❗ 💤 💬 ⬆️ ⬇️ ⬅️ ➡️ 🔄 🔴 🔵 ➕',
  work: '💻 📱 ⌨️ 🖨️ 📷 📧 📞 📎 📌 📝 📄 📁 📊 📈 📉 📅 ⏰ ⏳ 🔍 💡 🔔 🔒 🔑 🔗 🔧 ⚙️ 🐛 📦 🚚 🛒 💳 🧾',
  nature: '🐶 🐱 🐻 🐼 🦊 🐵 🦄 🐝 🌸 🌲 🌍 ☀️ 🌧️ ⚡ ❄️ 🌈',
  food: '☕ 🍕 🍔 🍎 🍪 🎂 🍺 🥂',
  fun: '🎉 🎁 🏆 🎯 ⚽ 🎵 🚀 ✈️',
};

export const EMOJI_GROUPS = Object.entries(LISTS).map(
  ([group, list]) => [group, list.split(' ')] as const
);

const ALL = EMOJI_GROUPS.flatMap(([, list]) => list);
/** What the frequent row shows until this browser has picks of its own. */
const USUAL = '👍 🙏 😊 🎉 😃 😕 😭 👎'.split(' ');
const PICKS_KEY = 'helpdesk-emoji';

/** How often each emoji was picked in this browser. */
function picks(): Record<string, number> {
  try {
    const stored = JSON.parse(localStorage.getItem(PICKS_KEY) ?? '{}');
    return Object.fromEntries(
      ALL.filter(e => typeof stored?.[e] === 'number').map(e => [e, stored[e]])
    );
  } catch {
    return {};
  }
}

export function frequentEmoji() {
  const picked = Object.entries(picks())
    .sort(([, a], [, b]) => b - a)
    .map(([emoji]) => emoji);
  return [...new Set([...picked, ...USUAL])].slice(0, EMOJI_COLUMNS);
}

export function rememberEmoji(emoji: string) {
  const stored = picks();
  try {
    localStorage.setItem(
      PICKS_KEY,
      JSON.stringify({ ...stored, [emoji]: (stored[emoji] ?? 0) + 1 })
    );
  } catch {
    // Not counted; the emoji is in the message all the same.
  }
}

export const emojiName = (emoji: string, t: Translate) =>
  t(`emoji.${emoji}`).split(',')[0] ?? emoji;

const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The emoji whose name or keywords hold every word of the query, with or without its accents. */
export function searchEmoji(query: string, t: Translate) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return ALL.filter(emoji => {
    const text = fold(t(`emoji.${emoji}`));
    return words.every(word => text.includes(word));
  });
}
