import { describe, expect, it } from 'vitest';

import { type HelpdeskConfig, resolveConfig } from './config';

const config = (identityTokenSecret?: string) =>
  ({
    db: { capabilities: {} },
    inboxes: { support: {} },
    identityTokenSecret,
  }) as unknown as HelpdeskConfig;

describe('identityTokenSecret', () => {
  it('refuses a secret short enough to guess offline', () => {
    expect(() => resolveConfig(config('helpdesk2026'))).toThrow(
      /identityTokenSecret.*32 bytes/
    );
  });

  it('accepts 32 bytes or more, or none at all', () => {
    expect(() => resolveConfig(config('x'.repeat(32)))).not.toThrow();
    expect(() => resolveConfig(config())).not.toThrow();
  });
});

describe('referenceFormat', () => {
  const format = (referenceFormat: string) => () =>
    resolveConfig({ ...config(), referenceFormat });

  it.each(['###X-###X', 'X-#-#-X', '####', '2026-####', 'VIP##'])(
    'accepts %s',
    value => {
      expect(format(value)).not.toThrow();
    }
  );

  it.each([
    '',
    'ABC',
    'random',
    '###x',
    '-###',
    '###-',
    '##--##',
    '## ##',
    '#+#',
    '#'.repeat(33),
  ])('refuses "%s"', value => {
    expect(format(value)).toThrow(/Invalid referenceFormat/);
  });
});
