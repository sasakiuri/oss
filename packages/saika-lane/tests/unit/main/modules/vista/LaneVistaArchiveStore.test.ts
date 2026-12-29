// SPDX-License-Identifier: Apache-2.0
import {
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { AR60 } from '@/main/modules/competition/domain/competitionTypes';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Session } from '@/main/modules/session/domain/Session';
import type { LaneVistaArchive } from '@/main/modules/vista/application/LaneVistaArchive';
import { laneVistaDefinition } from '@/main/modules/vista/application/LaneVistaProjection';
import { LaneVistaArchiveStore } from '@/main/modules/vista/infra/LaneVistaArchiveStore';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, openSync: vi.fn(fs.openSync) };
});

const session = Session.create(Discipline.airRifle10m());
const definition = laneVistaDefinition(CompetitionState.create('competition', session.id, AR60.config), session)!;

function archive(subjectId: string, incarnation = 0): LaneVistaArchive {
  return {
    competitionId: 'competition',
    incarnation,
    sessionIds: [session.id],
    snapshot: {
      protocolVersion: 1,
      sourceId: 'lane',
      subjectId,
      generation: 'generation',
      revision: 2,
      capturedAt: 1234,
      label: subjectId,
      phase: 'ACTIVE',
      finished: false,
      definition,
      participants: [],
      ranking: null,
      clock: null,
    },
  };
}

describe('LaneVistaArchiveStore', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'vista-archives-'));
  });

  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('restores each run by subject and selects the highest incarnation independent of filenames', async () => {
    const store = new LaneVistaArchiveStore(directory, 'lane');
    const earlier = archive('\u521D\u56DE', 1);
    const latest = { ...archive('A', 2), extension: 'retained' };
    await store.persist(earlier);
    await store.persist(latest);
    writeFileSync(join(directory, 'notes.txt'), '{');

    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.byCompetition.get('competition')).toEqual(latest);
    expect(restored.bySubject.get('\u521D\u56DE')).toEqual(earlier.snapshot);
    expect(restored.bySubject.get('A')).toEqual(latest.snapshot);
    expect(restored.hasUnreadableFiles).toBe(false);
    expect(restored.unavailableSubjects.size).toBe(0);
  });

  it('protects an unreadable subject and any saved run belonging to the same competition', async () => {
    const healthy = archive('B');
    const store = new LaneVistaArchiveStore(directory, 'lane');
    await store.persist(healthy);
    const file = join(directory, '41.json');
    const corrupt = JSON.stringify({ ...archive('A'), sessionIds: [17] });
    writeFileSync(file, corrupt);

    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.isBlocked('competition')).toBe(true);
    expect(restored.unavailableSubjects.get('A')).toBeNull();
    expect(restored.unavailableSubjects.get('B')).toEqual(healthy.snapshot);
    await expect(restored.persist(archive('A'))).rejects.toThrow('protected for recovery');
    await expect(restored.persist(healthy)).rejects.toThrow('protected for recovery');
    expect(readFileSync(file, 'utf8')).toBe(corrupt);
    expect(restored.bySubject.has('A')).toBe(false);
    expect(restored.byCompetition.get('competition')).toEqual(healthy);
  });

  it('retains a foreign source without making its snapshot current', async () => {
    await new LaneVistaArchiveStore(directory, 'lane').persist(archive('\u5927\u4F1A'));
    const restored = new LaneVistaArchiveStore(directory, 'other');
    expect(restored.bySubject.size).toBe(0);
    expect(restored.byCompetition.size).toBe(0);
    expect(restored.unavailableSubjects.get('\u5927\u4F1A')).toBeNull();
    expect(restored.isBlocked('competition')).toBe(true);
  });

  it('does not restore a snapshot under a different subject than its filename', async () => {
    const file = join(directory, '41.json');
    const saved = JSON.stringify(archive('B'));
    writeFileSync(file, saved);
    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.bySubject.size).toBe(0);
    expect(restored.unavailableSubjects.get('A')).toBeNull();
    expect(restored.isBlocked('competition')).toBe(true);
    await expect(restored.persist(archive('A'))).rejects.toThrow('protected for recovery');
    expect(readFileSync(file, 'utf8')).toBe(saved);
  });

  it('protects the subject for recovery when opening returns a different valid archive', async () => {
    const file = join(directory, '41.json');
    const other = join(directory, 'other.dat');
    const saved = JSON.stringify(archive('A'));
    writeFileSync(file, saved);
    writeFileSync(other, saved);
    const replacement = openSync(other, 'r');
    vi.mocked(openSync).mockReturnValueOnce(replacement);

    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(() => fstatSync(replacement)).toThrow(expect.objectContaining({ code: 'EBADF' }));
    expect(restored.hasUnreadableFiles).toBe(true);
    expect(restored.bySubject.size).toBe(0);
    expect(restored.unavailableSubjects.get('A')).toBeNull();
    await expect(restored.persist(archive('A', 1))).rejects.toThrow('protected for recovery');
    expect(readFileSync(file, 'utf8')).toBe(saved);
    expect(readFileSync(other, 'utf8')).toBe(saved);
    expect(new LaneVistaArchiveStore(directory, 'lane').bySubject.get('A')).toEqual(archive('A').snapshot);
  });

  it.for(['hard', 'symbolic'])('does not trust a %s link to an otherwise valid archive', async (kind, context) => {
    if (kind === 'symbolic' && process.platform === 'win32') context.skip();
    const file = join(directory, '41.json');
    const original = join(directory, 'original');
    const saved = JSON.stringify(archive('A'));
    writeFileSync(original, saved);
    (kind === 'hard' ? linkSync : symlinkSync)(original, file);
    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.bySubject.size).toBe(0);
    expect(restored.unavailableSubjects.get('A')).toBeNull();
    await expect(restored.persist(archive('A'))).rejects.toThrow('protected for recovery');
    expect(readFileSync(original, 'utf8')).toBe(saved);
  });

  it('rejects broken UTF-8 even if a substituted character would pass the schema', () => {
    const saved = Buffer.from(JSON.stringify(archive('A')));
    saved[saved.indexOf('"label":"A"') + 9] = 0xff;
    writeFileSync(join(directory, '41.json'), saved);
    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.bySubject.size).toBe(0);
    expect(restored.unavailableSubjects.get('A')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('rejects a redirected archive directory at startup or on write', async () => {
    const path = join(directory, 'snapshots');
    const store = new LaneVistaArchiveStore(path, 'lane');
    rmSync(path, { recursive: true });
    symlinkSync(directory, path, 'dir');
    expect(() => new LaneVistaArchiveStore(path, 'lane')).toThrow('directory');
    await expect(store.persist(archive('A'))).rejects.toThrow('directory');
    expect(store.bySubject.size).toBe(0);
  });

  it('protects oversized archives on disk and does not persist a file it cannot restore', async () => {
    const oversized = { ...archive('A'), extension: ' '.repeat(32 * 1024 * 1024) };
    const store = new LaneVistaArchiveStore(directory, 'lane');
    await expect(store.persist(oversized)).rejects.toThrow('size limit');
    expect(store.bySubject.size).toBe(0);
    writeFileSync(join(directory, '41.json'), JSON.stringify(oversized));
    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.bySubject.size).toBe(0);
    expect(restored.unavailableSubjects.get('A')).toBeNull();
  });

  it('publishes neither index entry when a replacement fails on disk', async () => {
    const store = new LaneVistaArchiveStore(directory, 'lane');
    const previous = archive('A');
    await store.persist(previous);
    // An existing directory prevents the atomic rename, even when the test runs as root.
    mkdirSync(join(directory, '42.json'));
    await expect(store.persist(archive('B', 1))).rejects.toThrow();
    expect(store.byCompetition.get('competition')).toBe(previous);
    expect(store.bySubject.get('A')).toBe(previous.snapshot);
    expect(store.bySubject.has('B')).toBe(false);
  });

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])('protects an invalid incarnation of %s', (incarnation) => {
    writeFileSync(join(directory, '41.json'), JSON.stringify(archive('A', incarnation)));
    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.byCompetition.size).toBe(0);
    expect(restored.isBlocked('competition')).toBe(true);
    expect(restored.unavailableSubjects.get('A')).toBeNull();
  });

  it('does not trust an oversized competition identifier from an unreadable archive', () => {
    const competitionId = 'X'.repeat(257);
    writeFileSync(join(directory, '41.json'), JSON.stringify({ competitionId }));
    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.isBlocked(competitionId)).toBe(false);
    expect(restored.isBlocked('A')).toBe(true);
  });

  it('does not invent a subject for malformed hexadecimal names or invalid UTF-8', () => {
    for (const name of ['41z', '41f', 'ff']) writeFileSync(join(directory, `${name}.json`), '{');
    const restored = new LaneVistaArchiveStore(directory, 'lane');
    expect(restored.hasUnreadableFiles).toBe(true);
    expect(restored.unavailableSubjects.size).toBe(0);
    expect(restored.isBlocked('A')).toBe(false);
  });
});
