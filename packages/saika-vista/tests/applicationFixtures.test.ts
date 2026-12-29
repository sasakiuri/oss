// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';

import { afterTest, cleanUp } from './applicationFixtures';

it('releases the remaining resources after a failed shutdown without retrying it in the next test', async () => {
  const error = new Error('Disk full');
  const removeDirectory = vi.fn(async () => undefined);
  const stop = vi.fn(async () => {
    throw error;
  });
  afterTest(removeDirectory);
  afterTest(stop);
  await expect(cleanUp()).rejects.toBe(error);
  expect(stop).toHaveBeenCalledBefore(removeDirectory);
  await expect(cleanUp()).resolves.toBeUndefined();
  expect(stop).toHaveBeenCalledOnce();
  expect(removeDirectory).toHaveBeenCalledOnce();
});

it('reports every cleanup failure in reverse registration order', async () => {
  const close = new Error('Cannot close');
  const stop = new Error('Cannot stop');
  afterTest(async () => {
    throw close;
  });
  afterTest(async () => {
    throw stop;
  });
  await expect(cleanUp()).rejects.toMatchObject({ errors: [stop, close] });
});
