// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';

import { createCatalogRefresh } from '../../scripts/lib/document-catalog';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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
