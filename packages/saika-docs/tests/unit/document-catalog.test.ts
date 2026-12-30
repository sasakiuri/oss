// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { parseDocument } from '@/entities/document/parse';

import { createCatalogRefresh, createCatalogWriter } from '../../scripts/lib/document-catalog';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('preserves catalog bytes through edits, reordering, external changes and deletion', async ({ onTestFinished }) => {
  const directory = await mkdtemp(join(tmpdir(), 'saika-catalog-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'nested', 'documents.json');
  const write = createCatalogWriter(output);
  const first = parseDocument('a.md', '# A "quoted" title\n\nText 📖').record;
  const second = parseDocument('b.md', '# Second\n\nBody').record;
  const edited = parseDocument('b.md', '# Edited\n\nReplacement \uFFFD').record;
  await write([first, second]);
  expect(await readFile(output, 'utf8')).toBe(JSON.stringify([first, second]) + '\n');
  await utimes(output, 1, 1);
  const saved = await stat(output);
  await write([first, second]);
  expect((await stat(output)).mtimeMs).toBe(saved.mtimeMs);

  await write([edited, first]);
  const expected = JSON.stringify([edited, first]) + '\n';
  expect(await readFile(output, 'utf8')).toBe(expected);
  await writeFile(output, '[]');
  await write([edited, first]);
  expect(await readFile(output, 'utf8')).toBe(expected);
  await write([]);
  expect(await readFile(output, 'utf8')).toBe('[]\n');
});

it('keeps an existing catalog whose decoded UTF-8 text matches', async ({ onTestFinished }) => {
  const directory = await mkdtemp(join(tmpdir(), 'saika-catalog-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'documents.json');
  const record = parseDocument('a.md', '# A\n\nReplacement \uFFFD').record;
  const data = Buffer.from(JSON.stringify([record]) + '\n');
  const pos = data.indexOf('\uFFFD');
  expect(pos).toBeGreaterThan(0);
  const existing = Buffer.concat([data.subarray(0, pos), Buffer.from([0xff]), data.subarray(pos + 3)]);
  await writeFile(output, existing);
  await createCatalogWriter(output)([record]);
  expect(await readFile(output)).toEqual(existing);
});

it('reads the completed save once after a burst of Markdown changes', async () => {
  vi.useFakeTimers();
  let content = '';
  const seen: string[] = [];
  const refresh = createCatalogRefresh(async () => {
    seen.push(content);
  });
  refresh();
  await vi.advanceTimersByTimeAsync(30);
  refresh();
  await vi.advanceTimersByTimeAsync(30);
  content = 'complete';
  await vi.advanceTimersByTimeAsync(20);
  expect(seen).toEqual(['complete']);
});

it('runs only the latest queued scan after a failed scan finishes', async () => {
  vi.useFakeTimers();
  const error = new Error('invalid YAML');
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  const first = Promise.withResolvers<void>();
  const generate = vi.fn<() => Promise<void>>().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
  const refresh = createCatalogRefresh(generate);
  for (let i = 0; i < 3; i++) {
    refresh();
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(generate).toHaveBeenCalledTimes(1);
  first.reject(error);
  await vi.advanceTimersByTimeAsync(0);
  expect(report).toHaveBeenCalledWith(error);
  expect(generate).toHaveBeenCalledTimes(2);
});
