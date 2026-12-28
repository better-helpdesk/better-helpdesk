/** `reference` is a conversation's `code`, or its `number` when it has none. */
export function formatReference(
  prefix: string,
  reference: number | string
): string {
  return `${prefix}-${reference}`;
}

export function parseReference(
  prefix: string,
  value: string
): number | undefined {
  const match = new RegExp(`^${prefix}-(\\d{1,10})$`, 'i').exec(value.trim());
  const number = Number(match?.[1]);
  // The column is an int4; anything larger can never match and would throw.
  return match && number <= 2_147_483_647 ? number : undefined;
}

/** What an `X` in `referenceFormat` stands for: no I and no O, which read as 1 and 0. */
export const REFERENCE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

/** A reference without its prefix, as `code` stores it; undefined for text that is no reference of this prefix. */
export function referenceCode(
  prefix: string,
  value: string
): string | undefined {
  const text = value.trim().toUpperCase();
  const start = `${prefix}-`.toUpperCase();
  const code = text.slice(start.length);
  return text.startsWith(start) && /^[A-Z\d-]+$/.test(code) ? code : undefined;
}

/** Finds references in text: numbered ones under any prefix, and those `format` gives. */
export function referencePattern(prefix = '', format?: string | null) {
  const numbered = '[A-Z]{2,}-\\d{4,}';
  // Not the start of a longer reference, such as one an earlier format gave.
  const end = '\\b(?!-[A-Z\\d])';
  if (!format) return new RegExp(`\\b${numbered}${end}`, 'g');
  const start = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const code = format
    .replaceAll('X', `[${REFERENCE_LETTERS}]`)
    .replaceAll('#', '\\d');
  // The store lengthens a code by digits once its format runs out.
  return new RegExp(`\\b(?:${start}-${code}\\d*|${numbered})${end}`, 'g');
}

/** The image types a browser shows in an `<img>`; animated GIF and WebP play there on their own. */
export const isInlineImage = (file: { contentType?: string }) =>
  /^image\/(png|jpeg|gif|webp)$/.test(file.contentType ?? '');
