// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';

import { DisplayPolls } from '../src/main/DisplayPolls';

it('runs each source and peer once while pending, even when both have the same id', async () => {
  const polls = new DisplayPolls();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const source = { key: 'source:one', run: vi.fn(() => gate) } as const;
  const peer = { key: 'peer:one', run: vi.fn(async () => undefined) } as const;
  polls.startRound([source, peer, source]);
  polls.startRound([peer, source]);
  expect(source.run).toHaveBeenCalledOnce();
  expect(peer.run).toHaveBeenCalledOnce();
  expect([...polls.pending()]).toHaveLength(2);

  release();
  await Promise.all(polls.pending());
  expect([...polls.pending()]).toHaveLength(0);
  polls.startRound([source, peer]);
  await Promise.all(polls.pending());
  expect(source.run).toHaveBeenCalledTimes(2);
  expect(peer.run).toHaveBeenCalledTimes(2);
});

it('retains an error until its own retry succeeds and drops removed and previous round failures', async () => {
  const polls = new DisplayPolls();
  const poll = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error('Disconnected'))
    .mockResolvedValue(undefined);
  const source = { key: 'source:one', run: poll } as const;
  const peer = { key: 'peer:one', run: () => Promise.reject(new Error('Unavailable')) } as const;
  polls.startRound([source, peer]);
  await Promise.all(polls.pending());
  polls.failRound(new Error('Monitor not found'));
  expect([...polls.errors()]).toEqual(['Disconnected', 'Unavailable', 'Monitor not found']);

  polls.startRound([source]);
  expect([...polls.errors()]).toEqual(['Disconnected']);
  await Promise.all(polls.pending());
  expect([...polls.errors()]).toEqual([]);
});

it('keeps already started requests when a later poll throws synchronously', async () => {
  const polls = new DisplayPolls();
  const failure = new Error('Could not start');
  expect(() =>
    polls.startRound([
      { key: 'peer:one', run: () => Promise.reject(new Error('Peer lost')) },
      {
        key: 'source:one',
        run: () => {
          throw failure;
        },
      },
    ]),
  ).toThrow(failure);
  polls.failRound(failure);
  await Promise.all(polls.pending());
  expect([...polls.errors()]).toEqual(['Could not start', 'Peer lost']);
  polls.startRound([]);
  expect([...polls.errors()]).toEqual([]);
});
