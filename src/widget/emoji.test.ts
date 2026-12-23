import { describe, expect, it } from 'vitest';

import { translator } from '../ui/i18n';
import { EMOJI_COLUMNS, EMOJI_GROUPS, emojiName, searchEmoji } from './emoji';

describe('the emoji list', () => {
  it.each(['en', 'de', 'fr', 'it'] as const)('has a name for each in %s', l => {
    const t = translator(l);
    const unnamed = EMOJI_GROUPS.flatMap(([, list]) => list).filter(
      emoji => emojiName(emoji, t) === emoji
    );
    expect(unnamed).toEqual([]);
  });

  it('fills every row, which the arrow keys count on', () => {
    for (const [, list] of EMOJI_GROUPS)
      expect(list.length % EMOJI_COLUMNS).toBe(0);
  });

  it('is searched in the reader’s language, by every word, accents or not', () => {
    expect(searchEmoji('Daumen hoch', translator('de'))).toEqual(['👍']);
    expect(searchEmoji('eclair', translator('fr'))).toContain('⚡');
    expect(searchEmoji('  THUMBS   up ', translator('en'))).toEqual(['👍']);
    expect(searchEmoji('zebra', translator('it'))).toEqual([]);
  });
});
