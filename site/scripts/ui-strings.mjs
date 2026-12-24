// The string tables are not exported from the package, so the docs' UI strings
// page reads them from the repository's source. Run this after changing
// src/ui/i18n.ts or src/admin/i18n.ts; test/docs-reference.test.ts fails until you do.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

export const outFile = fileURLToPath(
  new URL('../app/docs/ui-strings.json', import.meta.url)
);

const files = ['../../src/ui/i18n.ts', '../../src/admin/i18n.ts'];

export function uiStrings() {
  const table = locale =>
    Object.assign(
      {},
      ...files.map(file => {
        const source = readFileSync(new URL(file, import.meta.url), 'utf8');
        const pattern = new RegExp(
          `^const ${locale}(?:: [^=]+)? = (\\{[\\s\\S]*?^\\})`,
          'm'
        );
        const body = source.match(pattern)?.[1];
        if (!body) throw new Error(`${pattern} matches nothing in ${file}`);
        return runInNewContext(`(${body})`);
      })
    );
  return `${JSON.stringify(
    {
      en: table('en'),
      de: table('de'),
      fr: table('fr'),
      it: table('it'),
    },
    null,
    2
  )}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(outFile, uiStrings());
}
