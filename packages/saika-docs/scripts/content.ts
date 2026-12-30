// SPDX-License-Identifier: Apache-2.0
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import chokidar from 'chokidar';

import { siteLinkUrl } from '../src/entities/document/links';
import { createNavigation } from '../src/entities/document/navigation';
import { parseDocument, type ParsedDocument } from '../src/entities/document/parse';

import { createCatalogRefresh, documentCatalogPath } from './lib/document-catalog';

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

type ParsedSource = { source: string; document: ParsedDocument };
let previousSources = new Map<string, ParsedSource>();

async function readDocuments(directory: string, files: Map<string, ParsedSource>): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || excluded.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await readDocuments(path, files);
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const source = await readFile(path, 'utf8');
    const cached = previousSources.get(path);
    files.set(
      path,
      cached?.source === source
        ? cached
        : { source, document: parseDocument(relative(root, path).replaceAll('\\', '/'), source) },
    );
  }
}

async function generate() {
  // Keep only the latest scan. A change in one file can invalidate an unchanged file's links.
  const files = new Map<string, ParsedSource>();
  await readDocuments(root, files);
  previousSources = files;
  const documents = Array.from(files.values(), ({ document }) => document).sort((a, b) =>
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
  // The standalone HTML, PDF and Pandoc editions all read this catalog.
  const { ordered } = createNavigation(documents.map(({ record }) => record));
  const serialized = `${JSON.stringify(ordered)}\n`;
  // Decode the multi-megabyte catalog once instead of joining decoded chunks.
  const previous = await readFile(output)
    .then((bytes) => bytes.toString('utf8'))
    .catch(() => '');
  if (previous !== serialized) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, serialized);
  }
  console.log(`Prepared ${documents.length} Markdown documents; links and headings verified.`);
}

await generate();
if (process.argv.includes('--watch')) {
  const refresh = createCatalogRefresh(generate);
  chokidar
    .watch(root, {
      ignoreInitial: true,
      ignored: (path) =>
        relative(root, path)
          .split(/[\\/]/)
          .some((part) => part.startsWith('.') || excluded.has(part)),
    })
    .on('all', (_event, path) => {
      if (path.endsWith('.md')) refresh();
    });
}
