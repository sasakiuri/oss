// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { allMigrations } from '@/main/shared-infra/sqlite/migrations';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

interface PublishedFile {
  file: string;
  sha256: string;
}

interface PublishedMigration extends PublishedFile {
  version: number;
  name: string;
}

const migrationDirectory = fileURLToPath(
  new URL('../../../../src/main/shared-infra/sqlite/migrations/', import.meta.url),
);
const published = JSON.parse(readFileSync(new URL('./published-migrations.json', import.meta.url), 'utf8')) as {
  /** The unversioned schema every Lane database starts from, created before the migrations run. */
  baseSchema: PublishedFile;
  migrations: PublishedMigration[];
};
const publishedFiles = [published.baseSchema, ...published.migrations];

/** Module specifiers of static, side-effect and re-export statements, dynamic imports and require calls. */
function importedModules(source: string): string[] {
  return [
    ...source.matchAll(/^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]/gm),
    ...source.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm),
    ...source.matchAll(/\b(?:import|require)\s*\(\s*['"`]([^'"`]+)['"`]/g),
  ].map((match) => match[1]!);
}

describe('published Lane migrations', () => {
  it('keeps the base schema and every published migration source byte-identical', () => {
    for (const { file, sha256 } of publishedFiles) {
      const actual = createHash('sha256')
        .update(readFileSync(`${migrationDirectory}${file}`))
        .digest('hex');
      expect(actual, `${file} is published; add a new migration instead of editing it`).toBe(sha256);
    }
  });

  it('registers exactly the listed migrations, in order, one file each', () => {
    expect(allMigrations.map(({ version, name }) => ({ version, name }))).toEqual(
      published.migrations.map(({ version, name }) => ({ version, name })),
    );
    expect(
      readdirSync(migrationDirectory)
        .filter((file) => /^\d{3}_.+\.ts$/.test(file))
        .sort(),
    ).toEqual(published.migrations.map(({ file }) => file));
    for (const { version, file } of published.migrations)
      expect(file.startsWith(String(version).padStart(3, '0'))).toBe(true);
  });

  it('finds every form of module reference', () => {
    const source = [
      "import { a } from './a';",
      'import type {',
      '  B,',
      "} from '../b';",
      "import '../c';",
      "export { d } from '../d';",
      "export * from '../e';",
      "const f = await import('../f');",
      "const g = require('../g');",
      'const sql = `SELECT id from shots`;',
    ].join('\n');
    expect(importedModules(source).sort()).toEqual(['../b', '../c', '../d', '../e', '../f', '../g', './a']);
  });

  it('keeps the published files independent of current feature code', () => {
    for (const { file } of publishedFiles) {
      const source = readFileSync(`${migrationDirectory}${file}`, 'utf8');
      expect(
        importedModules(source).filter((specifier) => !/^(\.\/Migration|node:.+|zod|better-sqlite3)$/.test(specifier)),
        `${file} must not import application or protocol code`,
      ).toEqual([]);
    }
  });

  it('creates the pinned schema on an empty database', async () => {
    const db = createSqliteDb(':memory:');
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(published.migrations.at(-1)!.version);
      const objects = db.prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type, name').all() as {
        sql: string;
      }[];
      await expect(`${objects.map(({ sql }) => `${sql};`).join('\n\n')}\n`).toMatchFileSnapshot(
        './migrated-schema.txt',
      );
    } finally {
      db.close();
    }
  });
});
