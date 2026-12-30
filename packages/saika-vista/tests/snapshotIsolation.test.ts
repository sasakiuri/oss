// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AtomicStore } from '../src/main/AtomicStore';
import { DisplayState } from '../src/main/DisplayState';
import { DocumentSchema, newDocument } from '../src/main/document';
import { VistaApplication } from '../src/main/VistaApplication';
import type { SnapshotEntry } from '../src/shared/model';

import { cleanUp, desktopPort, temporaryDirectory } from './applicationFixtures';
import { monitor, screenConfig, snapshot } from './fixtures';

let directory: string;
let file: string;
beforeEach(async () => {
  directory = await temporaryDirectory('vista-isolation-');
  file = join(directory, 'vista.json');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanUp();
});

const entry = (revision = 1): SnapshotEntry => ({
  snapshot: snapshot(revision),
  state: 'live',
  receivedAt: Date.now(),
  error: null,
});
const healthy = (revision = 1): SnapshotEntry => ({
  ...entry(revision),
  snapshot: { ...snapshot(revision), subjectId: 'healthy-session' },
});
const faults = ['missing', 'type', 'range', 'version', 'identity', 'score-precision', 'duplicate-series'] as const;
const receivedFaults = [...faults, 'non-finite', 'null'] as const;
function invalidEntry(fault: (typeof receivedFaults)[number]): unknown {
  const original = entry(2);
  if (fault === 'duplicate-series') {
    const { series } = original.snapshot.participants[0]!;
    series.push({ ...series[0]! });
    return original;
  }
  if (fault === 'null') return null;
  if (fault === 'non-finite') {
    original.snapshot.participants[0]!.shots[0]!.x = Infinity;
    return original;
  }
  if (fault === 'score-precision') {
    original.snapshot.participants[0]!.shots[0]!.score = 10.04;
    return original;
  }
  if (fault === 'missing') {
    const incomplete: Record<string, unknown> = { ...original.snapshot };
    delete incomplete.participants;
    return { ...original, snapshot: incomplete };
  }
  if (fault === 'type') return { ...original, snapshot: { ...original.snapshot, participants: 'invalid' } };
  if (fault === 'version') return { ...original, snapshot: { ...original.snapshot, protocolVersion: 9000 } };
  if (fault === 'identity') return { ...original, snapshot: { ...original.snapshot, sourceId: null } };
  return {
    ...original,
    snapshot: {
      ...original.snapshot,
      participants: [{ ...original.snapshot.participants[0]!, currentStage: 99 }],
    },
  };
}
const config = () => ({
  ...screenConfig(),
  selections: [...screenConfig().selections, { ...screenConfig().selections[0]!, subjectId: 'healthy-session' }],
});
const monitors = [monitor()];
async function restore() {
  const store = new AtomicStore(file, DocumentSchema);
  return { state: new DisplayState(await store.read(newDocument), store, vi.fn()), store };
}

it.each(['first', 'last'])('restores the latest saved revision when its newest heartbeat comes %s', async (order) => {
  const latest = entry(4);
  const older = entry(2);
  older.snapshot.participants[0]!.name = 'Earlier name';
  older.snapshot.capturedAt = latest.snapshot.capturedAt + 1;
  const heartbeat = structuredClone(latest);
  heartbeat.snapshot.capturedAt -= 1;
  const snapshots = [latest, heartbeat, older];
  if (order === 'last') snapshots.reverse();
  await writeFile(file, JSON.stringify({ ...newDocument(), screens: [config()], snapshots }));
  const { state } = await restore();
  expect(state.getEntries()).toEqual([{ ...latest, state: 'saved' }]);
  expect(state.snapshotErrors()).toBeNull();
  await expect(state.updateEntry(entry(3))).rejects.toThrow('older source snapshot');
  await state.updateEntry(healthy());
  const restarted = (await restore()).state;
  expect(restarted.document.snapshots).toHaveLength(2);
  expect(restarted.getEntries()).toContainEqual({ ...latest, state: 'saved' });
});

it.each(['revision', 'generation', 'fingerprint', 'definition'])(
  'isolates conflicting saved copies by %s until a replacement is committed',
  async (conflict) => {
    const original = entry(3);
    const other = entry(conflict === 'revision' ? 3 : 2);
    if (conflict === 'revision') other.snapshot.participants[0]!.total = 99;
    if (conflict === 'generation') other.snapshot.generation = 'another-run';
    if (conflict === 'fingerprint') other.snapshot.definition.fingerprint = 'b'.repeat(64);
    if (conflict === 'definition') other.snapshot.definition.name = 'Other definition';
    const copies = [original, other, structuredClone(original)];
    const raw = invalidEntry('version');
    const snapshots = [...copies, raw, healthy()];
    await writeFile(file, JSON.stringify({ ...newDocument(), screens: [config()], snapshots }));
    const { state } = await restore();
    expect(state.getEntries().map(({ snapshot }) => snapshot.subjectId)).toEqual(['healthy-session']);
    expect(state.snapshotErrors()).toContain('Conflicting saved snapshots for lane-one / session-one');
    expect(state.snapshotErrors([healthy().snapshot])).toBeNull();
    await state.updateEntry(healthy(2));
    const { state: restarted, store } = await restore();
    expect(restarted.document.snapshots).toHaveLength(snapshots.length);
    expect(restarted.document.snapshots).toEqual(expect.arrayContaining([...copies, raw]));
    vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
    await expect(restarted.updateEntry(entry(4))).rejects.toThrow('Disk full');
    expect(restarted.snapshotErrors()).toContain('Conflicting saved snapshots');
    expect((await restore()).state.getEntries()).toHaveLength(1);
    await restarted.updateEntry(entry(4));
    const recovered = (await restore()).state;
    expect(recovered.snapshotErrors()).toBeNull();
    expect(recovered.document.snapshots).toHaveLength(3);
    expect(recovered.document.snapshots).toContainEqual(raw);
    expect(recovered.getEntries().map(({ snapshot }) => snapshot.revision)).toEqual([2, 4]);
  },
);

it.each(faults)(
  'isolates a saved snapshot with invalid %s and preserves its original through recovery and restart',
  async (fault) => {
    const raw = invalidEntry(fault);
    await writeFile(file, JSON.stringify({ ...newDocument(), screens: [config()], snapshots: [healthy(), raw] }));
    const { state } = await restore();
    expect(state.audience('screen-one').entries).toHaveLength(1);
    expect(state.getEntries()[0]).toMatchObject({ state: 'saved', snapshot: { subjectId: 'healthy-session' } });
    expect(state.snapshotErrors()).toContain(
      fault === 'identity' ? 'entry 2 (identity unavailable)' : 'lane-one / session-one',
    );

    await state.apply({ ...config(), revision: 2, name: 'Updated screen' }, monitors);
    await state.updateEntry(healthy(2));
    expect(JSON.parse(await readFile(file, 'utf8')).snapshots).toContainEqual(raw);
    const restarted = (await restore()).state;
    expect(restarted.document.screens[0]?.name).toBe('Updated screen');
    expect(restarted.getEntries()[0]?.snapshot.revision).toBe(2);
    expect(restarted.snapshotErrors()).not.toBeNull();

    await restarted.updateEntry(entry(3));
    expect(restarted.getEntries().find((value) => value.snapshot.subjectId === 'session-one')).toMatchObject({
      state: 'live',
      snapshot: { revision: 3, participants: snapshot().participants },
    });
    expect(JSON.parse(await readFile(file, 'utf8')).snapshots).toContainEqual(raw);
    const recovered = (await restore()).state;
    expect(recovered.getEntries()).toHaveLength(2);
    expect(recovered.getEntries().find((value) => value.snapshot.subjectId === 'session-one')?.snapshot.revision).toBe(
      3,
    );
    const identityError = expect.stringContaining('identity unavailable');
    expect(recovered.snapshotErrors()).toEqual(fault === 'identity' ? identityError : null);
  },
);

it.each(receivedFaults)(
  'isolates a received snapshot with invalid %s and commits healthy subjects atomically',
  async (fault) => {
    const { state, store } = await restore();
    await state.apply(config(), monitors);
    const old = entry();
    await Promise.all([state.updateEntry(old), state.updateEntry(healthy())]);
    const owner = { controllerId: 'controller', controllerGeneration: 1 };
    await state.register(owner);
    const before = state.getEntries();
    const frame = {
      ...owner,
      sequence: 1,
      configs: [{ id: 'screen-one', revision: 1 }],
      entries: [invalidEntry(fault), healthy(2)],
    };
    vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
    await expect(state.receiveFrame(frame)).rejects.toThrow('Disk full');
    expect(state.getEntries()).toEqual(before);
    expect(state.snapshotErrors()).toBeNull();
    await state.receiveFrame(frame);
    expect(state.getEntries().find((value) => value.snapshot.subjectId === 'healthy-session')?.snapshot.revision).toBe(
      2,
    );
    const retained = state.getEntries().find((value) => value.snapshot.subjectId === 'session-one')!;
    expect(retained.snapshot).toEqual(old.snapshot);
    const identified = fault !== 'identity' && fault !== 'null';
    expect(state.snapshotErrors()).toContain(identified ? 'lane-one / session-one' : 'identity unavailable');
    const invalid = { state: 'stale', error: expect.stringContaining('is invalid') };
    expect(retained).toMatchObject(identified ? invalid : old);
    expect(
      (await restore()).state.getEntries().find((value) => value.snapshot.subjectId === 'session-one')?.snapshot,
    ).toEqual(old.snapshot);
    await expect(state.receiveFrame(frame)).rejects.toThrow('older display frame');

    await state.receiveFrame({ ...frame, sequence: 2, entries: [entry(3), healthy(3)] });
    expect(state.snapshotErrors()).toBeNull();
    expect(state.getEntries().every((value) => value.state === 'live' && value.error === null)).toBe(true);
  },
);

it.each(receivedFaults)(
  'rejects invalid %s through direct state updates while accepting a healthy batched subject',
  async (fault) => {
    const { state } = await restore();
    const old = entry();
    await state.updateEntry(old);
    const results = await Promise.allSettled([
      state.updateEntry(invalidEntry(fault) as SnapshotEntry),
      state.updateEntry(healthy(2)),
    ]);
    expect(results.map((result) => result.status)).toEqual(['rejected', 'fulfilled']);
    expect(state.getEntries().find((value) => value.snapshot.subjectId === 'session-one')).toEqual(old);
    expect(state.getEntries().find((value) => value.snapshot.subjectId === 'healthy-session')?.snapshot.revision).toBe(
      2,
    );
    const restored = (await restore()).state.getEntries();
    expect(restored).toHaveLength(2);
    expect(restored.find((value) => value.snapshot.subjectId === 'session-one')?.snapshot).toEqual(old.snapshot);
  },
);

it('compares each arrival with the latest staged revision even before a batch is saved', async () => {
  const { state, store } = await restore();
  const writes = vi.spyOn(store, 'write');
  const results = await Promise.allSettled([
    state.updateEntry(entry(3)),
    state.updateEntry(entry(2)),
    state.updateEntry(invalidEntry('identity') as SnapshotEntry),
    state.updateEntry(healthy(2)),
  ]);
  expect(results).toEqual([
    { status: 'fulfilled', value: { durable: true } },
    { status: 'rejected', reason: new Error('An older source snapshot was rejected') },
    {
      status: 'rejected',
      reason: expect.objectContaining({ message: expect.stringContaining('entry 3 (identity unavailable)') }),
    },
    { status: 'fulfilled', value: { durable: true } },
  ]);
  expect(writes).toHaveBeenCalledOnce();
  expect((await restore()).state.getEntries().map((value) => value.snapshot.revision)).toEqual([3, 2]);
});

it('keeps the pinned definition when only the fingerprint changes on a newer revision', async () => {
  const { state, store } = await restore();
  const original = entry();
  await state.updateEntry(original);
  const replacement = entry(2);
  replacement.snapshot.definition.fingerprint = 'b'.repeat(64);
  const writes = vi.spyOn(store, 'write');
  await expect(state.updateEntry(replacement)).rejects.toThrow('The selected subject changed its display definition');
  expect(writes).not.toHaveBeenCalled();
  expect(state.getEntries()[0]?.snapshot).toEqual(original.snapshot);
});

it.each(['first', 'last'] as const)(
  'keeps a damaged subject stale when the malformed entry is %s in the same frame',
  async (order) => {
    const { state } = await restore();
    const owner = { controllerId: 'controller', controllerGeneration: 1 };
    await state.register(owner);
    await state.apply(config(), monitors, owner);
    const frame = { ...owner, configs: [{ id: 'screen-one', revision: 1 }] };
    await state.receiveFrame({ ...frame, sequence: 1, entries: [entry(), healthy()] });
    const latest = entry(3);
    const repeated = [invalidEntry('missing'), latest];
    if (order === 'last') repeated.reverse();

    await state.receiveFrame({ ...frame, sequence: 2, entries: [repeated[0], healthy(2), repeated[1]] });
    expect(state.getEntries()[0]).toMatchObject({
      snapshot: latest.snapshot,
      state: 'stale',
      error: expect.stringContaining('is invalid'),
    });
    expect(state.getEntries()[1]).toMatchObject({ snapshot: { revision: 2 }, state: 'live' });
    expect(state.snapshotErrors()).toContain('lane-one / session-one');
    expect((await restore()).state.getEntries()[0]?.snapshot).toEqual(latest.snapshot);

    await state.receiveFrame({ ...frame, sequence: 3, entries: [entry(4), healthy(3)] });
    expect(state.getEntries()[0]).toMatchObject({ snapshot: { revision: 4 }, state: 'live', error: null });
    expect(state.snapshotErrors()).toBeNull();
  },
);

it.each(['first', 'last'] as const)(
  'pauses only the mixed subject when its older revision comes %s in a single frame',
  async (order) => {
    const { state } = await restore();
    const owner = { controllerId: 'controller', controllerGeneration: 1 };
    await state.register(owner);
    await state.apply(config(), monitors, owner);
    const frame = { ...owner, configs: [{ id: 'screen-one', revision: 1 }] };
    await state.receiveFrame({ ...frame, sequence: 1, entries: [entry(1), healthy()] });
    const latest = entry(3);
    const copies = [entry(2), latest];
    if (order === 'last') copies.reverse();

    await state.receiveFrame({ ...frame, sequence: 2, entries: [copies[0], healthy(2), copies[1]] });
    expect(state.getEntries()).toMatchObject([
      { state: 'stale', snapshot: latest.snapshot, error: 'An older source snapshot was rejected' },
      { state: 'live', snapshot: { revision: 2 } },
    ]);
    expect((await restore()).state.getEntries()[0]?.snapshot).toEqual(latest.snapshot);

    await state.receiveFrame({ ...frame, sequence: 3, entries: [latest, latest] });
    expect(state.getEntries()[0]).toMatchObject({ state: 'live', snapshot: latest.snapshot, error: null });
  },
);

it.each(['omitted', 'duplicate'] as const)(
  'rejects a frame with %s screen metadata before refreshing any subject or consuming its sequence',
  async (fault) => {
    const { state, store } = await restore();
    const owner = { controllerId: 'controller', controllerGeneration: 1 };
    await state.register(owner);
    await state.apply(screenConfig(), monitors, owner);
    const otherMonitor = { ...monitor(), id: 'monitor-two', primary: false };
    await state.apply(
      { ...config(), id: 'screen-two', revision: 2, monitorId: otherMonitor.id },
      [...monitors, otherMonitor],
      owner,
    );
    const first = { id: 'screen-one', revision: 1 };
    const second = { id: 'screen-two', revision: 2 };
    const frame = { ...owner, sequence: 1, entries: [entry(), healthy()] };
    const writes = vi.spyOn(store, 'write');
    await expect(
      state.receiveFrame({ ...frame, configs: fault === 'omitted' ? [first] : [first, first] }),
    ).rejects.toThrow('applied configuration');
    expect(writes).not.toHaveBeenCalled();
    expect(state.getEntries()).toEqual([]);

    await state.receiveFrame({ ...frame, configs: [second, first] });
    expect(state.getEntries()).toHaveLength(2);
    expect(writes).toHaveBeenCalledOnce();
  },
);

it.each([
  ['older revision', 'An older source snapshot was rejected'],
  ['same revision', 'Conflicting data was received for the same snapshot revision'],
  ['generation', 'The selected subject changed generation'],
] as const)('keeps a rejected %s visible through later updates in the same frame', async (fault, message) => {
  const { state } = await restore();
  const owner = { controllerId: 'controller', controllerGeneration: 1 };
  await state.register(owner);
  await state.apply(config(), monitors, owner);
  const frame = { ...owner, configs: [{ id: 'screen-one', revision: 1 }] };
  await state.receiveFrame({ ...frame, sequence: 1, entries: [entry(3), healthy()] });
  const rejected = entry(fault === 'older revision' ? 2 : 3);
  if (fault === 'same revision') rejected.snapshot.participants[0]!.total = 99;
  if (fault === 'generation') rejected.snapshot.generation = 'other-generation';

  await state.receiveFrame({ ...frame, sequence: 2, entries: [rejected, healthy(2), entry(4)] });
  expect(state.getEntries()).toMatchObject([
    { state: 'stale', snapshot: { revision: 4 }, error: expect.stringContaining(message) },
    { state: 'live', snapshot: { revision: 2 } },
  ]);
  expect(state.snapshotErrors()).toBeNull();
  expect((await restore()).state.getEntries()[0]?.snapshot.revision).toBe(4);

  await state.receiveFrame({ ...frame, sequence: 3, entries: [entry(4)] });
  expect(state.getEntries()[0]).toMatchObject({ state: 'live', error: null });
});

it('requires each frame subject to be selected on the source that sent it', async () => {
  const { state, store } = await restore();
  const owner = { controllerId: 'controller', controllerGeneration: 1 };
  await state.register(owner);
  const screen = config();
  screen.selections[1]!.sourceId = 'lane-two';
  await state.apply(screen, monitors, owner);
  const frame = { ...owner, sequence: 1, configs: [{ id: screen.id, revision: screen.revision }] };
  const writes = vi.spyOn(store, 'write');
  const second = healthy();
  second.snapshot.sourceId = 'lane-two';

  await expect(state.receiveFrame({ ...frame, entries: [healthy()] })).rejects.toThrow('unselected subject');
  await expect(state.receiveFrame({ ...frame, entries: [entry(), healthy()] })).rejects.toThrow('unselected subject');
  await expect(state.receiveFrame({ ...frame, entries: [entry(), second, healthy()] })).rejects.toThrow(
    'unselected subject',
  );
  expect(writes).not.toHaveBeenCalled();
  await state.receiveFrame({ ...frame, entries: [second, entry()] });
  expect(state.getEntries().map(({ snapshot }) => snapshot.sourceId)).toEqual(['lane-two', 'lane-one']);
  const updated = healthy(2);
  updated.snapshot.sourceId = 'lane-two';
  await state.receiveFrame({ ...frame, sequence: 2, entries: [updated] });
  expect(state.getEntries().map(({ snapshot }) => snapshot.revision)).toEqual([2, 1]);
});

it('rejects an unselected subject before committing any part of a frame or consuming its sequence', async () => {
  const { state, store } = await restore();
  const owner = { controllerId: 'controller', controllerGeneration: 1 };
  await state.register(owner);
  await state.apply(config(), monitors, owner);
  const frame = { ...owner, sequence: 1, configs: [{ id: 'screen-one', revision: 1 }] };
  const writes = vi.spyOn(store, 'write');
  await expect(
    state.receiveFrame({
      ...frame,
      entries: [entry(3), invalidEntry('identity'), { snapshot: { ...snapshot(), subjectId: 'other' } }],
    }),
  ).rejects.toThrow('unselected subject');
  expect(writes).not.toHaveBeenCalled();
  expect(state.snapshotErrors()).toBeNull();
  await state.receiveFrame({ ...frame, entries: [entry(3), entry(2), healthy()] });
  expect(state.getEntries()).toMatchObject([
    { state: 'stale', snapshot: { revision: 3 }, error: 'An older source snapshot was rejected' },
    { state: 'live', snapshot: { revision: 1 } },
  ]);
  expect(state.snapshotErrors()).toBeNull();
});

it('clears a received subject error when a valid direct update recovers that subject', async () => {
  const { state } = await restore();
  await state.apply(config(), monitors);
  await state.updateEntry(entry());
  const owner = { controllerId: 'controller', controllerGeneration: 1 };
  await state.register(owner);
  await state.receiveFrame({
    ...owner,
    sequence: 1,
    configs: [{ id: 'screen-one', revision: 1 }],
    entries: [invalidEntry('range')],
  });
  expect(state.snapshotErrors()).toContain('is invalid');
  await state.updateEntry(entry(3));
  expect(state.snapshotErrors()).toBeNull();
  expect(state.getEntries()[0]).toMatchObject({ state: 'live', error: null });
});

it('keeps frame diagnostics until an ownership change is durable, then permits local recovery', async () => {
  const { state, store } = await restore();
  await state.apply(config(), monitors);
  await state.updateEntry(entry());
  const owner = { controllerId: 'controller', controllerGeneration: 1 };
  await state.register(owner);
  await state.receiveFrame({
    ...owner,
    sequence: 1,
    configs: [{ id: 'screen-one', revision: 1 }],
    entries: [invalidEntry('range'), null],
  });
  const failure = state.snapshotErrors();
  expect(failure).toContain('identity unavailable');
  vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('Disk full'));
  await expect(state.transact((document) => ({ ...document, controller: null }))).rejects.toThrow('Disk full');
  expect(state.snapshotErrors()).toBe(failure);
  await state.transact((document) => ({ ...document, controller: null }));
  await state.updateEntry(entry(3));
  expect(state.snapshotErrors()).toBeNull();
  expect(state.getEntries()[0]).toMatchObject({ state: 'live', error: null });
  expect((await restore()).state.getEntries()[0]?.error).toBeNull();
});

it.each([
  { version: 9000 },
  { secret: 123 },
  { controller: { id: 'controller', generation: 'invalid' } },
  { snapshots: {} },
  { screens: [null] },
])('preserves fatal document envelope and authority validation: %j', async (changes) => {
  const raw = JSON.stringify({ ...newDocument(), ...changes });
  await writeFile(file, raw);
  await expect(restore()).rejects.toThrow('not changed');
  expect(await readFile(file, 'utf8')).toBe(raw);
});

it.each([
  { conflict: 'screen ID', second: { ...screenConfig(2), monitorId: 'monitor-two' } },
  { conflict: 'monitor assignment', second: { ...screenConfig(2), id: 'screen-two' } },
])('rejects a duplicate $conflict before opening any saved audience window', async ({ second }) => {
  const raw = JSON.stringify({ ...newDocument(), screens: [screenConfig(), second] });
  await writeFile(file, raw);
  const desktop = desktopPort();
  const start = VistaApplication.start(directory, desktop).then((app) => app.stop());
  await expect(start).rejects.toThrow('file was not changed');
  expect(desktop.open).not.toHaveBeenCalled();
  expect(await readFile(file, 'utf8')).toBe(raw);
});

it('still rejects malformed JSON without replacing the saved file', async () => {
  await writeFile(file, '{');
  await expect(restore()).rejects.toThrow('not changed');
  expect(await readFile(file, 'utf8')).toBe('{');
});

it.each([
  { controllerId: 'intruder' },
  { controllerGeneration: 2 },
  { entries: {} },
  { sequence: -1 },
  { configs: [{ id: 'screen-one', revision: 2 }] },
  { entries: [{ ...healthy(), snapshot: { ...healthy().snapshot, subjectId: 'unselected' } }] },
])('rejects frame envelope, ownership and selection violations: %j', async (changes) => {
  const { state, store } = await restore();
  await state.apply(config(), monitors);
  const owner = { controllerId: 'controller', controllerGeneration: 1 };
  await state.register(owner);
  const writes = vi.spyOn(store, 'write');
  await expect(
    state.receiveFrame({
      ...owner,
      sequence: 1,
      configs: [{ id: 'screen-one', revision: 1 }],
      entries: [healthy(2)],
      ...changes,
    }),
  ).rejects.toThrow();
  expect(writes).not.toHaveBeenCalled();
  expect(state.getEntries()).toEqual([]);
});

it('starts audience screens and exposes isolated saved failures to the operator without blocking edits', async () => {
  const raw = invalidEntry('range');
  await writeFile(file, JSON.stringify({ ...newDocument(), screens: [config()], snapshots: [healthy(), raw, null] }));
  const desktop = desktopPort({ monitors: () => monitors, status: () => ({ revision: 1, alive: true }) });
  const app = await VistaApplication.start(directory, desktop);
  try {
    expect(desktop.open).toHaveBeenCalledWith(config());
    expect(app.view().error).toContain('lane-one / session-one');
    expect(app.view().error).toContain('entry 3 (identity unavailable)');
    expect(app.node().screens[0]?.error).toContain('lane-one / session-one');
    expect(app.state.audience('screen-one').entries[0]?.snapshot.subjectId).toBe('healthy-session');
    await app.command({
      type: 'apply',
      nodeId: app.identity.sourceId,
      config: { ...config(), revision: 2, standby: true },
    });
    expect(app.node().screens[0]?.appliedRevision).toBe(2);
    const persisted = JSON.parse(await readFile(file, 'utf8'));
    expect(persisted.snapshots).toContainEqual(raw);
    expect(persisted.snapshots).toContain(null);
  } finally {
    await app.stop();
  }
});
