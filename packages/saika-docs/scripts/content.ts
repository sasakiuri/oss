// SPDX-License-Identifier: Apache-2.0
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import chokidar from 'chokidar';

import { siteLinkUrl } from '../src/entities/document/links';
import { parseDocument, type ParsedDocument } from '../src/entities/document/parse';

import { documentCatalogPath } from './lib/document-catalog';

const root = fileURLToPath(new URL('../', import.meta.url));
const excluded = new Set([
  'node_modules',
  'AGENTS.md',
  'AGENTS.local.md',
  'CLAUDE.md',
  'src',
  'scripts',
  'tests',
  'e2e',
  'dist',
  'out',
  'coverage',
  'reports',
  'tools',
  'storybook-static',
  'playwright-report',
  'test-results',
]);

async function readDocuments(directory: string): Promise<ParsedDocument[]> {
  const records: ParsedDocument[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || excluded.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) records.push(...(await readDocuments(path)));
    if (entry.isFile() && entry.name.endsWith('.md'))
      records.push(parseDocument(relative(root, path).replaceAll('\\', '/'), await readFile(path, 'utf8')));
  }
  return records;
}

async function generate() {
  const documents = (await readDocuments(root)).sort((a, b) =>
    a.record.sourcePath.localeCompare(b.record.sourcePath, 'en'),
  );
  const routes = new Map<string, Set<string>>();
  for (const { record } of documents) {
    if (record.image) await access(join(root, 'public', record.image.slice(1)));
    if (routes.has(record.href)) throw new Error(`Duplicate route: ${record.href}`);
    routes.set(record.href, new Set(record.headings.map(({ id }) => id)));
  }
  for (const { record, links } of documents) {
    for (const link of links) {
      const url = siteLinkUrl(link, record.href);
      if (!url) continue;
      const target = routes.get(url.pathname);
      if (!target) throw new Error(`Broken document link in ${record.sourcePath}: ${link}`);
      if (url.hash && !target.has(decodeURIComponent(url.hash.slice(1)))) {
        throw new Error(`Missing heading in ${record.sourcePath}: ${link}`);
      }
    }
  }
  const output = join(root, documentCatalogPath);
  const serialized = `${JSON.stringify(documents.map(({ record }) => record))}\n`;
  const previous = await readFile(output, 'utf8').catch(() => '');
  if (previous !== serialized) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, serialized);
  }
  console.log(`Prepared ${documents.length} Markdown documents; links and headings verified.`);
}

await generate();
if (process.argv.includes('--watch')) {
  let pending = Promise.resolve();
  chokidar
    .watch(root, {
      ignoreInitial: true,
      ignored: (path) =>
        relative(root, path)
          .split(/[\\/]/)
          .some((part) => part.startsWith('.') || excluded.has(part)),
    })
    .on('all', (_event, path) => {
      if (!path.endsWith('.md')) return;
      pending = pending.then(generate).catch((error: unknown) => console.error(error));
    });
}
