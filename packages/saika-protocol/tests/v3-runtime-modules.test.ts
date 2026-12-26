// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

import { describe, expect, it } from 'vitest';

// saika-node loads the named v3 exports as type-stripped JavaScript, in development and from the office media,
// where each module is written as its own file at its subpath. See saika-node/src/office-protocol.mjs.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string;
  exports: Record<string, string | null>;
};
const runtimeExports = Object.entries(manifest.exports).filter(
  (entry): entry is [string, string] => typeof entry[1] === 'string' && /^\.\/v3(?:-node)?\/[a-z-]+$/.test(entry[0]),
);
const runtimeSpecifiers = new Set(runtimeExports.map(([name]) => manifest.name + name.slice(1)));

function importedSpecifiers(code: string): string[] {
  const statements = /\b(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(?\s*['"]([^'"]+)['"]/g;
  return [...code.matchAll(statements)].map((match) => match[1] ?? match[2]!);
}

describe('v3 runtime modules', () => {
  it('include the wire JSON reader', () => {
    expect(runtimeSpecifiers).toContain('@sasakiuri/saika-protocol/v3/json');
  });

  it.each(runtimeExports)(
    '%s is erasable TypeScript that imports only builtins and v3 runtime exports',
    (_, target) => {
      expect(target).toMatch(/^\.\/src\/v3(?:-node)?\/[a-z-]+\.ts$/);
      const code = stripTypeScriptTypes(readFileSync(new URL('../' + target, import.meta.url), 'utf8'));
      const foreign = importedSpecifiers(code).filter(
        (specifier) => !specifier.startsWith('node:') && !runtimeSpecifiers.has(specifier),
      );
      expect(foreign).toEqual([]);
    },
  );

  it('finds value imports that type stripping keeps', () => {
    const code = stripTypeScriptTypes(
      "import type { A } from './a';\nimport { type B } from './b';\nimport { c } from 'node:c';\nexport * from './d';",
    );
    expect(importedSpecifiers(code)).toEqual(['./b', 'node:c', './d']);
  });
});
