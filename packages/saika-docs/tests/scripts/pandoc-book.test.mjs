// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const scripts = new URL('../../scripts/', import.meta.url);

test('Pandoc embeds diagram blocks in their Markdown context and preserves literal examples', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'saika-pandoc-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const output = path.join(cwd, 'dist/docs');
  await mkdir(path.join(output, 'diagrams'), { recursive: true });
  await mkdir(path.join(cwd, '.generated'));
  await mkdir(path.join(cwd, 'scripts'));
  for (const file of ['pandoc-diagrams.lua', 'pandoc.yaml'])
    await copyFile(new URL(file, scripts), path.join(cwd, 'scripts', file));

  const source = 'digraph { a -> b }';
  const image = `diagrams/${createHash('sha256').update(source).digest('hex')}.png`;
  const example = ['````markdown', '```mermaid', 'flowchart LR', 'a --> b', '```', '````'].join('\n');
  const markdown = [example, `> ~~~graphviz:example.dot\n> ${source}\n> ~~~`].join('\n\n');
  await writeFile(
    path.join(cwd, '.generated/documents.json'),
    JSON.stringify([{ href: '/', sourcePath: 'README.md', headings: [], markdown }]),
  );
  const generate = () =>
    execFileSync(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('pandoc-book.ts', scripts))],
      {
        cwd,
        stdio: 'pipe',
      },
    );

  assert.throws(generate, (error) => error.stderr.toString().includes(image));
  await copyFile(new URL('../../public/icon-192.png', import.meta.url), path.join(output, image));
  generate();
  const book = await readFile(path.join(output, 'saika-manual.md'), 'utf8');
  assert.ok(book.includes(example));
  assert.ok(book.includes(`> ![文書内の図](${image})`));
});
