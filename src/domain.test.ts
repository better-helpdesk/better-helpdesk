import { describe, expect, it } from 'vitest';

import {
  formatReference,
  parseReference,
  referenceCode,
  referencePattern,
} from './domain';

describe('references', () => {
  it('round-trips', () => {
    expect(parseReference('DG', formatReference('DG', 1042))).toBe(1042);
  });

  it('accepts lower case and surrounding whitespace', () => {
    expect(parseReference('DG', ' dg-7 ')).toBe(7);
  });

  it('rejects a number the int4 column cannot hold', () => {
    expect(parseReference('DG', 'DG-2147483647')).toBe(2_147_483_647);
    expect(parseReference('DG', 'DG-2147483648')).toBeUndefined();
    expect(parseReference('DG', 'DG-99999999999999999999')).toBeUndefined();
  });

  it('rejects another prefix or trailing text', () => {
    expect(parseReference('DG', 'DIV-7')).toBeUndefined();
    expect(parseReference('DG', 'DG-7x')).toBeUndefined();
  });

  it('takes the prefix off in either case, and nothing under another one', () => {
    expect(referenceCode('DG', ' dg-321t-345s ')).toBe('321T-345S');
    expect(referenceCode('DG', 'DG-1042')).toBe('1042');
    expect(referenceCode('DG', 'DIV-321T-345S')).toBeUndefined();
    expect(referenceCode('DG', 'DG-')).toBeUndefined();
    expect(referenceCode('DG', 'DG-321T\0')).toBeUndefined();
  });

  it.each([
    ['###X-###X', 'DG-321T-345S', ['DG-321T-345S']],
    ['X-#-#-X', 'DG-A-1-2-Z, DG-I-1-2-Z', ['DG-A-1-2-Z']],
    // Lengthened by the store once the format ran out.
    ['##', 'DG-12, DG-4711 and UTF-16', ['DG-12', 'DG-4711']],
    ['####-XX', 'DG-1234-AB', ['DG-1234-AB']],
    ['###X-###X', 'DG-1042 from before', ['DG-1042']],
    [null, 'DG-1042, not DG-321T-345S', ['DG-1042']],
    // Given by an earlier format: no link beats one to half of it.
    [null, 'DG-1234-AB', []],
    ['###X-###X', 'DG-1234-5678', []],
    [null, 'DG-1042-related', ['DG-1042']],
  ])('finds the references of %s in text', (format, text, found) => {
    const matches = text.matchAll(referencePattern('DG', format));
    expect([...matches].map(m => m[0])).toEqual(found);
  });
});

describe('deriveSubject', () => {
  it('cuts a long first line at a word boundary with an ellipsis', async () => {
    const { deriveSubject } = await import('./service');
    expect(
      deriveSubject(
        'Hi, we are a Treuhand with 14 clients preparing for ISO 27001. Can devguard handle it?'
      )
    ).toBe(
      'Hi, we are a Treuhand with 14 clients preparing for ISO 27001. Can…'
    );
    expect(deriveSubject('Short one\nmore')).toBe('Short one');
  });

  it('never keeps half an emoji', async () => {
    const { deriveSubject } = await import('./service');
    const start = 'x'.repeat(69);
    expect(deriveSubject(`${start}😀 and more`)).toBe(`${start}…`);
  });
});

describe('ipBucket', () => {
  it('groups an IPv6 host by its /64 and leaves IPv4 alone', async () => {
    const { ipBucket } = await import('./service');
    expect(ipBucket('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(ipBucket('2001:0db8:0001:0002:ffff:1:2:3')).toBe(
      '2001:db8:1:2::/64'
    );
    expect(ipBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(ipBucket('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(ipBucket('203.0.113.7')).toBe('203.0.113.7');
  });
});
