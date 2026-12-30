// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AtomicStore } from '../src/main/AtomicStore';
import { DisplayState } from '../src/main/DisplayState';
import { DocumentSchema, newDocument, snapshotKey, withoutController } from '../src/main/document';
import { LIVE_DATA_MAX_AGE_MS } from '../src/shared/model';

import { monitor, screenConfig, snapshot } from './fixtures';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vista-state-'));
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

async function create() {
  const store = new AtomicStore(join(directory, 'vista.json'), DocumentSchema);
  const state = new DisplayState(await store.read(newDocument), store, vi.fn());
  return { state, store };
}
const monitors = [monitor()];

describe('durable display state', () => {
  it('restores settings, standby and the complete pinned target after restart without claiming live publication', async () => {
    const { state } = await create();
    await state.apply({ ...screenConfig(), standby: true }, monitors);
    await state.updateEntry({
      snapshot: { ...snapshot(), finished: true },
      state: 'live',
      receivedAt: Date.now(),
      error: null,
    });
    const { state: restarted } = await create();
    const audience = restarted.audience('screen-one');
    expect(audience.config.standby).toBe(true);
    expect(audience.entries[0]?.state).toBe('saved');
    expect(audience.entries[0]?.snapshot.participants[0]?.name).toBe('\u5c04\u6483 \u592a\u90ce');
    expect(audience.entries[0]?.snapshot.definition.target.shotDiameter).toBe(4.5);
  });

  it('filters in arrival order and remembers expired receipts even on unselected subjects', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { state } = await create();
    const now = Date.now();
    const config = screenConfig();
    await state.apply(config, monitors);
    const first = snapshot();
    const second = { ...first, subjectId: 'session-two' };
    await Promise.all(
      [first, second].map((data) => state.updateEntry({ snapshot: data, state: 'live', receivedAt: now, error: null })),
    );
    vi.setSystemTime(now + 60_000);
    expect(state.audience(config.id).entries.map((entry) => entry.snapshot.subjectId)).toEqual([first.subjectId]);

    vi.setSystemTime(now);
    const selection = config.selections[0]!;
    await state.apply(
      {
        ...screenConfig(2),
        selections: [{ ...selection, subjectId: second.subjectId }, selection],
      },
      monitors,
    );
    expect(state.audience(config.id).entries.map((entry) => [entry.snapshot.subjectId, entry.state])).toEqual([
      [first.subjectId, 'stale'],
      [second.subjectId, 'stale'],
    ]);
  });

  it('expires receipts even when the only selected subject is missing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { state } = await create();
    const now = Date.now();
    const first = snapshot();
    const second = { ...first, subjectId: 'session-two' };
    await Promise.all(
      [first, second].map((data) => state.updateEntry({ snapshot: data, state: 'live', receivedAt: now, error: null })),
    );
    const onlySecond = new Set([snapshotKey(second)]);
    vi.setSystemTime(now + LIVE_DATA_MAX_AGE_MS);
    expect(state.getEntries(onlySecond)).toMatchObject([{ state: 'live', snapshot: { subjectId: second.subjectId } }]);
    vi.setSystemTime(now + LIVE_DATA_MAX_AGE_MS + 1);
    expect(state.getEntries(new Set(['missing']))).toEqual([]);
    vi.setSystemTime(now);
    expect(state.getEntries(onlySecond)).toMatchObject([{ state: 'stale' }]);
    expect(state.getEntries().map((entry) => entry.state)).toEqual(['stale', 'stale']);
  });

  it('rechecks single-subject expiry on a new receipt of the same revision and on clock rollback', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { state } = await create();
    const now = Date.now();
    const data = snapshot();
    const selected = new Set([snapshotKey(data)]);
    const receive = (receivedAt: number) =>
      state.updateEntry({ snapshot: data, state: 'live', receivedAt, error: null });

    await receive(now);
    expect(state.getEntries(selected)[0]?.state).toBe('live');
    vi.setSystemTime(now + 1);
    await receive(now - LIVE_DATA_MAX_AGE_MS);
    expect(state.getEntries(selected)[0]?.state).toBe('stale');
    await receive(now + 1);
    expect(state.getEntries(selected)[0]?.state).toBe('live');
    vi.setSystemTime(now);
    expect(state.getEntries(selected)[0]?.state).toBe('stale');
    vi.setSystemTime(now + 1);
    expect(state.getEntries(selected)[0]?.state).toBe('stale');
  });

  it('rejects delayed settings and leaves durable settings unchanged when a write fails', async () => {
    const { state, store } = await create();
    await state.apply(screenConfig(2), monitors);
    await expect(state.apply({ ...screenConfig(1), name: 'Old screen' }, monitors)).rejects.toThrow('older');
    vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
    await expect(state.apply({ ...screenConfig(3), name: 'Unsaved screen' }, monitors)).rejects.toThrow('Disk full');
    expect(state.document.screens[0]?.name).toBe('North stand');
    expect((await create()).state.document.screens[0]?.revision).toBe(2);
  });

  it('keeps identification as an overlay over the newest configuration', async () => {
    const { state } = await create();
    await state.apply(screenConfig(), monitors);
    state.identifyScreen('screen-one');
    await state.apply({ ...screenConfig(2), standby: true }, monitors);
    expect(state.audience('screen-one').identifyUntil).toBeGreaterThan(Date.now());
    expect(state.audience('screen-one').config.standby).toBe(true);
  });

  it('clears identification only when removal is committed, even if the screen ID is reused', async () => {
    const { state, store } = await create();
    await state.apply(screenConfig(), monitors);
    state.identifyScreen('screen-one');
    const deadline = state.identifyUntil('screen-one');
    vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
    await expect(state.remove('screen-one')).rejects.toThrow('Disk full');
    expect(state.identifyUntil('screen-one')).toBe(deadline);
    await state.remove('screen-one');
    await state.apply(screenConfig(), monitors);
    expect(state.audience('screen-one').identifyUntil).toBe(0);
  });

  it('keeps a managed screen until the pending release finishes, even for a queued local removal', async () => {
    const { state, store } = await create();
    const owner = { controllerId: 'operator', controllerGeneration: 1 };
    const config = screenConfig();
    await state.register(owner);
    await state.apply(config, monitors, owner);
    state.identifyScreen(config.id);
    const deadline = state.identifyUntil(config.id);
    await expect(state.remove(config.id)).rejects.toThrow('Revoke remote control');

    const release = state.release(owner, state.document.secret);
    const removal = state.remove(config.id);
    await release;
    await expect(removal).rejects.toThrow('Display control is being released');
    expect(state.identifyUntil(config.id)).toBe(deadline);
    expect((await store.read(newDocument)).screens).toEqual([config]);

    await state.transact(withoutController);
    await state.remove(config.id);
    expect(state.identifyUntil(config.id)).toBe(0);
    expect((await store.read(newDocument)).screens).toEqual([]);
  });

  it('does not revive or extend identification when the system clock moves back', async () => {
    const { state } = await create();
    await state.apply(screenConfig(), monitors);
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    const start = Date.now();
    state.identifyScreen('screen-one');
    vi.advanceTimersByTime(9_999);
    expect(state.identifyUntil('screen-one')).toBe(start + 10_000);
    vi.setSystemTime(start + 1_000);
    vi.advanceTimersByTime(1);
    expect(state.identifyUntil('screen-one')).toBe(0);
    state.identifyScreen('screen-one');
    vi.setSystemTime(start + 12_000);
    expect(state.identifyUntil('screen-one')).toBe(0);
    vi.setSystemTime(start + 2_000);
    expect(state.identifyUntil('screen-one')).toBe(0);
  });

  it('retains a failed write through validation and no-op transactions until a successful save', async () => {
    const { state, store } = await create();
    await state.apply(screenConfig(), monitors);
    const write = vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
    await expect(state.apply(screenConfig(2), monitors)).rejects.toThrow('Disk full');
    await expect(state.apply({ ...screenConfig(3), monitorId: 'disconnected' }, monitors)).rejects.toThrow(
      'not connected',
    );
    await state.apply(screenConfig(), monitors);
    await expect(state.flush()).rejects.toThrow('Disk full');
    expect(state.document.screens[0]?.revision).toBe(1);
    expect(write).toHaveBeenCalledOnce();

    await state.apply(screenConfig(2), monitors);
    await expect(state.flush()).resolves.toBeUndefined();
    expect((await store.read(newDocument)).screens[0]?.revision).toBe(2);
  });

  it('never combines a new generation, conflicting revision, or new definition with pinned data', async () => {
    const { state } = await create();
    const entry = { snapshot: snapshot(3), state: 'live' as const, receivedAt: Date.now(), error: null };
    await state.updateEntry(entry);
    await expect(
      state.updateEntry({ ...entry, snapshot: { ...snapshot(4), generation: 'reset-two' } }),
    ).rejects.toThrow('generation');
    await expect(state.updateEntry({ ...entry, snapshot: snapshot(2) })).rejects.toThrow('older');
    const conflicting = snapshot(3);
    conflicting.participants[0]!.total = 99;
    await expect(state.updateEntry({ ...entry, snapshot: conflicting })).rejects.toThrow('Conflicting');
    const definition = snapshot(4);
    definition.definition.target.shotDiameter = 6;
    await expect(state.updateEntry({ ...entry, snapshot: definition })).rejects.toThrow('pinned definition');
    definition.revision = 3;
    await expect(state.updateEntry({ ...entry, snapshot: definition })).rejects.toThrow('pinned definition');
    expect(state.getEntries()[0]?.snapshot.revision).toBe(3);
  });

  it('refreshes an unchanged revision without saving, treating signed zero as the same coordinate', async () => {
    const { state, store } = await create();
    const before = snapshot();
    before.participants[0]!.shots[0]!.x = -0;
    const entry = { snapshot: before, state: 'live' as const, receivedAt: Date.now(), error: null };
    await state.updateEntry(entry);
    const write = vi.spyOn(store, 'write');
    const after = structuredClone(before);
    after.capturedAt++;
    after.participants[0]!.shots[0]!.x = 0;
    await state.updateEntry({ ...entry, snapshot: after, receivedAt: entry.receivedAt + 1 });
    expect(state.getEntries()[0]).toMatchObject({ snapshot: after, receivedAt: entry.receivedAt + 1 });

    after.participants[0]!.shots[0]!.corrected = true;
    await expect(state.updateEntry({ ...entry, snapshot: after })).rejects.toThrow('Conflicting');
    expect(write).not.toHaveBeenCalled();
  });

  it('replaces corrections and withdrawals atomically without replay or duplication', async () => {
    const { state } = await create();
    const original = snapshot();
    const entry = { snapshot: original, state: 'live' as const, receivedAt: Date.now(), error: null };
    await state.updateEntry(entry);
    await state.updateEntry(entry);
    const corrected = snapshot(2);
    corrected.participants[0]!.shots = [];
    corrected.participants[0]!.shotCount = 0;
    corrected.participants[0]!.total = 0;
    await state.updateEntry({ ...entry, snapshot: corrected });
    expect(state.getEntries()).toHaveLength(1);
    expect(state.getEntries()[0]?.snapshot.participants[0]?.shots).toHaveLength(0);
    expect(state.getEntries()[0]?.snapshot.participants[0]?.total).toBe(0);
  });

  it('validates overlapping arrivals inside the persistence queue and batches independent lanes', async () => {
    const { state, store } = await create();
    const writes = vi.spyOn(store, 'write');
    const entry = (revision: number) => ({
      snapshot: snapshot(revision),
      state: 'live' as const,
      receivedAt: Date.now(),
      error: null,
    });
    const results = await Promise.allSettled([state.updateEntry(entry(2)), state.updateEntry(entry(1))]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(state.getEntries()[0]?.snapshot.revision).toBe(2);
    writes.mockClear();
    const start = performance.now();
    await Promise.all(
      Array.from({ length: 100 }, (_, index) => {
        const item = entry(1);
        item.snapshot.sourceId = `lane-${index}`;
        return state.updateEntry(item);
      }),
    );
    expect(writes).toHaveBeenCalledTimes(1);
    expect(state.getEntries()).toHaveLength(101);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('flushes early without replacing per-entry rejection reasons with a batch write failure', async () => {
    const { state, store } = await create();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const writes = vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
    const entry = { snapshot: snapshot(2), state: 'live' as const, receivedAt: Date.now(), error: null };
    const results = Promise.allSettled([
      state.updateEntry(entry),
      state.updateEntry({ ...entry, snapshot: snapshot(1) }),
      state.updateEntry(entry, () => false),
    ]);
    await vi.advanceTimersByTimeAsync(19);
    expect(writes).not.toHaveBeenCalled();
    await expect(state.flush()).rejects.toThrow('Disk full');
    expect(await results).toMatchObject([
      { status: 'rejected', reason: { message: 'Disk full' } },
      { status: 'rejected', reason: { message: expect.stringContaining('older') } },
      { status: 'fulfilled', value: { durable: true } },
    ]);
    expect(state.getEntries()).toEqual([]);
    expect(writes).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a previously authenticated registration queued after pairing authority changes', async () => {
    const { state } = await create();
    const secret = state.document.secret;
    const rotation = state.transact((document) => ({ ...document, secret: 'b'.repeat(43), controller: null }));
    const registration = state.register({ controllerId: 'old-owner', controllerGeneration: 1 }, secret);
    await rotation;
    await expect(registration).rejects.toThrow('revoked');
    expect(state.document.controller).toBeNull();
  });

  it.each([false, true])('drains arrivals together after a blocked write, failed=%s', async (failed) => {
    const { state, store } = await create();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes = vi.spyOn(store, 'write').mockResolvedValue({ durable: true });
    writes.mockImplementationOnce(async () => {
      await blocked;
      if (failed) throw new Error('Disk full');
      return { durable: true };
    });
    const arrival = (index: number) =>
      state.updateEntry({
        snapshot: { ...snapshot(), sourceId: `blocked-lane-${index}` },
        state: 'live',
        receivedAt: Date.now(),
        error: null,
      });
    const first = Promise.allSettled([arrival(0)]);
    await vi.advanceTimersByTimeAsync(20);
    const waiting = [];
    for (let index = 1; index <= 3; index += 1) {
      waiting.push(arrival(index));
      await vi.advanceTimersByTimeAsync(30);
    }
    expect(writes).toHaveBeenCalledTimes(1);
    expect(state.getEntries()).toEqual([]);
    let flushed = false;
    const drained = state.flush().then(() => {
      flushed = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(flushed).toBe(false);
    release();
    await drained;
    expect((await first)[0]?.status).toBe(failed ? 'rejected' : 'fulfilled');
    await expect(Promise.all(waiting)).resolves.toEqual(Array.from({ length: 3 }, () => ({ durable: true })));
    expect(writes).toHaveBeenCalledTimes(2);
    expect(writes.mock.calls.map(([document]) => document.snapshots.length)).toEqual([1, failed ? 3 : 4]);
    expect(state.getEntries()).toHaveLength(failed ? 3 : 4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('checks authority again after a blocked batch yields to a queued registration', async () => {
    const { state, store } = await create();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes = vi.spyOn(store, 'write').mockResolvedValue({ durable: true });
    writes.mockImplementationOnce(async () => {
      await blocked;
      return { durable: true };
    });
    const entry = { snapshot: snapshot(), state: 'live' as const, receivedAt: Date.now(), error: null };
    const first = state.updateEntry(entry);
    await vi.advanceTimersByTimeAsync(20);
    const registration = state.register({ controllerId: 'new-owner', controllerGeneration: 1 });
    const stale = state.updateEntry({ ...entry, snapshot: snapshot(2) }, () => state.document.controller === null);
    await vi.advanceTimersByTimeAsync(30);
    const drained = state.flush();
    release();
    await Promise.all([first, registration, stale, drained]);
    expect(writes).toHaveBeenCalledTimes(2);
    expect(state.document.controller?.id).toBe('new-owner');
    expect(state.getEntries()[0]?.snapshot.revision).toBe(entry.snapshot.revision);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rechecks source authority when a batched update reaches the persistence queue', async () => {
    const { state } = await create();
    const pending = state.updateEntry(
      { snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null },
      () => state.document.controller === null,
    );
    await state.register({ controllerId: 'remote-owner', controllerGeneration: 1 });
    await pending;
    expect(state.getEntries()).toEqual([]);
    expect((await create()).state.getEntries()).toEqual([]);
  });

  it('fences old controllers, controller sessions and frame sequences', async () => {
    const { state } = await create();
    const owner = { controllerId: 'operator-one', controllerGeneration: 2 };
    await state.register(owner);
    await state.apply(screenConfig(), monitors, owner);
    await expect(state.register({ ...owner, controllerId: 'intruder' })).rejects.toThrow('Another controller');
    await expect(state.register({ ...owner, controllerGeneration: 1 })).rejects.toThrow('Another controller');
    const frame = {
      ...owner,
      sequence: 1,
      configs: [{ id: 'screen-one', revision: 1 }],
      entries: [{ snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null }],
    };
    await state.receiveFrame(frame);
    await expect(state.receiveFrame(frame)).rejects.toThrow('older');
    await state.register({ ...owner, controllerGeneration: 3 });
    await expect(state.receiveFrame({ ...frame, sequence: 2 })).rejects.toThrow('not registered');
    await expect(state.apply(screenConfig(2), monitors)).rejects.toThrow('managed remotely');
  });

  it('advances empty frames without rewriting saved history and retries a failed save', async () => {
    const { state, store } = await create();
    const owner = { controllerId: 'operator', controllerGeneration: 1 };
    await state.register(owner);
    await state.apply(screenConfig(), monitors, owner);
    const frame = { ...owner, configs: [{ id: 'screen-one', revision: 1 }], entries: [] };
    const write = vi.spyOn(store, 'write');
    await state.receiveFrame({ ...frame, sequence: 1 });
    expect(write).not.toHaveBeenCalled();
    const entries = [{ snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null }];
    await state.receiveFrame({ ...frame, sequence: 2, entries });
    await state.receiveFrame({ ...frame, sequence: 3 });
    await expect(state.receiveFrame({ ...frame, sequence: 3 })).rejects.toThrow('older display frame');
    expect(write).toHaveBeenCalledOnce();

    write.mockRejectedValueOnce(new Error('Disk full'));
    await expect(state.receiveFrame({ ...frame, sequence: 4, entries })).rejects.toThrow('Disk full');
    await state.receiveFrame({ ...frame, sequence: 4 });
    await expect(state.flush()).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledTimes(3);
    expect((await store.read(newDocument)).snapshots).toEqual(state.getEntries());
  });

  it('clears frame errors on an empty frame without changing saved entries', async () => {
    const { state, store } = await create();
    const owner = { controllerId: 'operator', controllerGeneration: 1 };
    await state.register(owner);
    await state.apply(screenConfig(), monitors, owner);
    const frame = { ...owner, configs: [{ id: 'screen-one', revision: 1 }] };
    const valid = { snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null };
    await state.receiveFrame({ ...frame, sequence: 1, entries: [valid, null] });
    expect(state.snapshotErrors()).not.toBeNull();
    const entries = state.getEntries();
    const write = vi.spyOn(store, 'write');

    await state.receiveFrame({ ...frame, sequence: 2, entries: [] });
    expect(state.snapshotErrors()).toBeNull();
    expect(state.getEntries()).toEqual(entries);
    expect(write).not.toHaveBeenCalled();
  });

  it('saves the restored state on the first empty frame after restarting', async () => {
    const { state } = await create();
    await state.updateEntry({ snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null });
    const owner = { controllerId: 'operator', controllerGeneration: 1 };
    await state.register(owner);
    const { state: restarted, store } = await create();
    const write = vi.spyOn(store, 'write');
    for (const sequence of [1, 2]) await restarted.receiveFrame({ ...owner, sequence, configs: [], entries: [] });
    expect(write).toHaveBeenCalledOnce();
    expect((await store.read(newDocument)).snapshots).toMatchObject([{ state: 'saved' }]);
  });

  it('rejects a frame for another configuration and avoids silently moving to a replacement monitor', async () => {
    const { state } = await create();
    await expect(state.apply({ ...screenConfig(), monitorId: 'new-monitor' }, monitors)).rejects.toThrow(
      'not connected',
    );
    const owner = { controllerId: 'operator', controllerGeneration: 1 };
    await state.register(owner);
    await state.apply(screenConfig(2), monitors, owner);
    await expect(
      state.receiveFrame({ ...owner, sequence: 1, configs: [{ id: 'screen-one', revision: 1 }], entries: [] }),
    ).rejects.toThrow('does not match');
  });

  it.each(['generation', 'conflicting revision', 'definition'] as const)(
    'preserves a subject with a rejected %s while durably accepting the other frame subjects',
    async (fault) => {
      const { state, store } = await create();
      const original = snapshot(3);
      const healthy = { ...snapshot(1), sourceId: 'lane-two', subjectId: 'session-two' };
      const entry = (value: ReturnType<typeof snapshot>) => ({
        snapshot: value,
        state: 'live' as const,
        receivedAt: Date.now(),
        error: null,
      });
      await state.apply(
        {
          ...screenConfig(),
          selections: [
            ...screenConfig().selections,
            { ...screenConfig().selections[0]!, sourceId: healthy.sourceId, subjectId: healthy.subjectId },
          ],
        },
        monitors,
      );
      await Promise.all([state.updateEntry(entry(original)), state.updateEntry(entry(healthy))]);
      const owner = { controllerId: 'replacement-controller', controllerGeneration: 1 };
      await state.register(owner);
      const rejected = snapshot(fault === 'conflicting revision' ? 3 : 4);
      if (fault === 'generation') rejected.generation = 'another-generation';
      if (fault === 'conflicting revision') rejected.participants[0]!.total = 99;
      if (fault === 'definition') rejected.definition.target.shotDiameter = 6;
      const frame = {
        ...owner,
        sequence: 1,
        configs: [{ id: 'screen-one', revision: 1 }],
        entries: [entry(rejected), entry({ ...healthy, revision: 2 })],
      };
      vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
      await expect(state.receiveFrame(frame)).rejects.toThrow('Disk full');
      expect(state.getEntries().map(({ snapshot }) => snapshot.revision)).toEqual([3, 1]);
      await state.receiveFrame(frame);
      expect(state.getEntries()[0]).toMatchObject({ snapshot: original, state: 'stale', error: expect.any(String) });
      expect(state.getEntries()[1]?.snapshot.revision).toBe(2);
      const restored = (await create()).state.getEntries();
      expect(restored[0]?.snapshot).toEqual(original);
      expect(restored[1]?.snapshot.revision).toBe(2);
      await expect(state.receiveFrame(frame)).rejects.toThrow('older display frame');
    },
  );

  it.each([-60_000, 60_000])('uses local receipt time when the controller clock differs by %i ms', async (offset) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.now();
    const { state } = await create();
    const owner = { controllerId: 'operator', controllerGeneration: 1 };
    await state.register(owner);
    await state.apply(screenConfig(), monitors, owner);
    const sourceSnapshot = { ...snapshot(), capturedAt: now + offset };
    await state.receiveFrame({
      ...owner,
      sequence: 1,
      configs: [{ id: 'screen-one', revision: 1 }],
      entries: [{ snapshot: sourceSnapshot, state: 'live', receivedAt: now + offset, error: null }],
    });
    expect(state.audience('screen-one').entries[0]).toMatchObject({ state: 'live', receivedAt: now });
    expect(state.getEntries()[0]?.snapshot.capturedAt).toBe(now + offset);
    vi.setSystemTime(now + 3000);
    await state.receiveFrame({
      ...owner,
      sequence: 2,
      configs: [{ id: 'screen-one', revision: 1 }],
      entries: [],
    });
    vi.setSystemTime(now + 4500);
    expect(state.audience('screen-one').entries[0]?.state).toBe('stale');
  });

  it('preserves unsupported or damaged storage rather than overwriting it', async () => {
    const file = join(directory, 'vista.json');
    await writeFile(file, '{"version":9000}');
    await expect(create()).rejects.toThrow('not changed');
    expect(await readFile(file, 'utf8')).toBe('{"version":9000}');
  });
});
