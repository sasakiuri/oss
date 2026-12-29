// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DirectorVistaSource } from '@/main/modules/vista/application/DirectorVistaSource';
import { SqliteVistaSourceStore } from '@/main/modules/vista/infra/SqliteVistaSourceStore';

import {
  useDirectorVistaFixture,
  competitionId,
  control,
  fire,
  identity,
  laneId,
  participantId,
  publishedAt,
  sessionId,
  shot,
  startedAt,
  vistaRecordSources,
} from '../../../../helpers/vista/directorVistaFixture';

// Director Vista source: Lane membership, session history and resets.
describe('Director Vista source', () => {
  const vista = useDirectorVistaFixture();

  it('keeps the competition generation when Lanes arrive after display selection', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe({ ...snapshot, lanes: [] });
    const waiting = await vista.source.snapshot(`${competitionId}:relay`);
    vista.source.observe(snapshot);
    const joined = await vista.source.snapshot(`${competitionId}:relay`);
    expect(joined.generation).toBe(waiting.generation);
    expect(joined.participants).toHaveLength(1);
  });

  it('removes departed members and accepts their later rejoin without restoring the old assignment', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    const joined = await vista.source.snapshot(`${competitionId}:relay`);
    expect(joined.participants.map((participant) => participant.id)).toEqual([participantId]);

    // A successful leave publishes the reduced membership independently of retained Lane topic clears.
    snapshot.competitions[0]!.laneIds = [];
    snapshot.competitions[0]!.publishedAt = publishedAt;
    vista.source.observe(snapshot);
    const departed = await vista.source.snapshot(`${competitionId}:relay`);
    expect(departed.participants).toEqual([]);
    expect(departed.ranking!.rows).toEqual([]);
    expect(departed.generation).toBe(joined.generation);

    vista.source = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaRecordSources(vista.db),
      vista.registry,
      vista.journal,
      vista.boardsForVista,
      identity,
      () => vista.checkedAt,
    );
    expect((await vista.source.snapshot(`${competitionId}:relay`)).participants).toEqual([]);

    snapshot.competitions[0]!.laneIds = [laneId];
    snapshot.lanes[0]!.assignment = null;
    const replacementSession = randomUUID();
    snapshot.lanes[0]!.competitionState!.sessionId = replacementSession;
    snapshot.lanes[0]!.score!.sessionId = replacementSession;
    vista.source.observe(snapshot);
    expect(vista.source.catalog().subjects[0]!.availability).toBe('available');
    const rejoined = await vista.source.snapshot(`${competitionId}:relay`);
    expect(rejoined.participants).toHaveLength(1);
    expect(rejoined.participants[0]).toMatchObject({
      id: `${laneId}:${replacementSession}`,
      name: null,
      shots: [],
      historyComplete: true,
    });
    expect(rejoined.generation).toBe(joined.generation);
  });

  it('preserves sighting history across the real preparation to match session rotation', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    const sighting = { ...shot(), mode: 'SIGHTING' as const, stageIndex: 0, scored: false, isRecorded: false };
    vista.journal.append(sighting);
    snapshot.lanes[0]!.competitionState!.phase = 'SIGHTING_COMPLETE';
    snapshot.lanes[0]!.competitionState!.currentSeries.shotsRecorded = 1;
    snapshot.lanes[0]!.competitionState!.publishedAt = publishedAt;
    vista.source.observe(snapshot);
    const before = await vista.source.snapshot(`${competitionId}:relay`);
    expect(before.participants[0]!.historyComplete).toBe(true);
    fire(snapshot);
    const matchSession = randomUUID();
    snapshot.lanes[0]!.competitionState!.sessionId = matchSession;
    snapshot.lanes[0]!.score!.sessionId = matchSession;
    vista.journal.append({ ...shot(), sessionId: matchSession });
    vista.source.observe(snapshot);
    const match = await vista.source.snapshot(`${competitionId}:relay`);
    expect(match.generation).toBe(before.generation);
    expect(match.participants[0]!.historyComplete).toBe(true);
    expect(match.participants[0]!.shots.map((shot) => shot.mode)).toEqual(['sighting', 'match']);
    expect(match.participants[0]!.total).toBe(10.4);
  });

  it.each(['sighting', 'match'] as const)(
    'reconciles a %s shot with later persisted Lane progress before the series completes',
    async (mode) => {
      const snapshot = control(vista.registry);
      vista.source.observe(snapshot);
      if (mode === 'sighting') {
        snapshot.competitions[0]!.phase = 'SIGHTING';
        snapshot.lanes[0]!.competitionState!.phase = 'SIGHTING';
      } else {
        fire(snapshot);
        snapshot.lanes[0]!.competitionState!.currentSeries.shotsRecorded = 0;
      }
      const observation = {
        ...shot(),
        mode: mode === 'sighting' ? ('SIGHTING' as const) : ('MATCH' as const),
        stageIndex: mode === 'sighting' ? 0 : 1,
        scored: mode === 'match',
        isRecorded: mode === 'match',
      };
      // The shot (and match score) can arrive before the counter's save and state publication.
      vista.journal.append(observation);
      vista.source.observe(snapshot);
      const pending = await vista.source.snapshot(`${competitionId}:relay`);
      expect(pending.participants[0]!.shots.map((shot) => shot.id)).toEqual([observation.shotId]);
      expect(pending.participants[0]!.historyComplete).toBe(false);

      snapshot.lanes[0]!.competitionState!.currentSeries.shotsRecorded = 1;
      snapshot.lanes[0]!.competitionState!.publishedAt = '2026-09-11T00:00:02.000Z';
      vista.source.observe(snapshot);
      const updated = await vista.source.snapshot(`${competitionId}:relay`);
      expect(updated.participants[0]).toMatchObject({
        mode,
        shotCount: 1,
        historyComplete: true,
        status: mode === 'sighting' ? 'SIGHTING' : 'MATCH',
      });
      expect(updated.revision).toBeGreaterThan(pending.revision);
      expect(updated.generation).toBe(pending.generation);
    },
  );

  it('keeps each newer Lane stream even if its publication differs only below a millisecond', async () => {
    const snapshot = control(vista.registry);
    const lane = snapshot.lanes[0]!;
    const newer = '2026-09-11T00:00:01.0000002Z';
    const older = '2026-09-11T00:00:01.0000001Z';
    lane.competitionState!.publishedAt = newer;
    lane.assignment!.publishedAt = newer;
    lane.score!.publishedAt = newer;
    vista.source.observe(snapshot);
    const store = new SqliteVistaSourceStore(vista.db);
    const currentLane = store.sources()[0]!.source.lanes[0];

    lane.competitionState!.publishedAt = older;
    lane.assignment!.publishedAt = older;
    lane.assignment!.athlete!.name = 'Older assignment';
    lane.score!.publishedAt = older;
    vista.source.observe(snapshot);

    expect(store.sources()[0]!.source.lanes[0]).toEqual(currentLane);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.participants[0]!.name).toBe('Athlete');
  });

  it('rejects an older competition snapshot before archiving a reset and preserves later shots', async () => {
    const snapshot = control(vista.registry);
    snapshot.competitions[0]!.publishedAt = '2026-09-11T00:00:02.0000002Z';
    vista.source.observe(snapshot);
    const row = vista.db.prepare('SELECT * FROM vista_competition_sources WHERE id = ?');
    const before = row.get(competitionId);
    // Competition, Lane score and command outcomes are separate upstream streams.
    // A newer reset result must not partially mutate a rejected older competition snapshot.
    const resetAt = '2026-09-11T00:00:03.000Z';
    snapshot.lanes[0]!.competitionState!.publishedAt = resetAt;
    snapshot.lanes[0]!.score!.publishedAt = resetAt;
    snapshot.lastCommand = {
      commandId: randomUUID(),
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId, status: 'done', acknowledgedAt: resetAt }],
    };
    for (const older of [startedAt, '2026-09-11T00:00:02.0000001Z']) {
      snapshot.competitions[0]!.publishedAt = older;
      vista.source.observe(snapshot);
      expect.soft(row.get(competitionId)).toEqual(before);
    }
    expect(vista.source.catalog().subjects.map((subject) => subject.id)).toEqual([`${competitionId}:relay`]);

    fire(snapshot);
    const firedAt = '2026-09-11T00:00:04.000Z';
    snapshot.competitions[0]!.publishedAt = firedAt;
    snapshot.lanes[0]!.competitionState!.publishedAt = firedAt;
    snapshot.lanes[0]!.score!.publishedAt = firedAt;
    const observation = { ...shot(), publishedAt: new Date(firedAt), firedAt: new Date(firedAt) };
    vista.journal.append(observation);
    vista.source.observe(snapshot);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.participants[0]).toMatchObject({ total: 10.4, shotCount: 1, historyComplete: true });
    expect(result.participants[0]!.shots.map((value) => value.id)).toEqual([observation.shotId]);
  });

  it.each(['score', 'competitionState'] as const)('waits for fresh %s before accepting a reset', (stream) => {
    const snapshot = control(vista.registry);
    const lane = snapshot.lanes[0]!;
    lane[stream]!.publishedAt = '2026-09-11T00:00:01.0000002Z';
    vista.source.observe(snapshot);
    const store = new SqliteVistaSourceStore(vista.db);
    const initial = store.sources();
    const commandId = randomUUID();
    snapshot.lastCommand = {
      commandId,
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId, status: 'done' }],
    };
    lane[stream]!.publishedAt = '2026-09-11T00:00:01.0000001Z';
    vista.source.observe(snapshot);
    expect(store.sources()).toEqual(initial);

    lane.competitionState!.publishedAt = lane.score!.publishedAt = '2026-09-11T00:00:02.000Z';
    vista.source.observe(snapshot);
    expect(store.sources().map(({ id }) => id)).toEqual([competitionId, `${competitionId}:reset:${commandId}`]);
    expect(store.sources()[0]!.source.shotWindows[laneId]!.before).toBe(lane.score!.publishedAt);
  });

  it('ignores a delayed reset acknowledgement for a departed Lane', () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    snapshot.competitions[0]!.laneIds = [];
    snapshot.lastCommand = {
      commandId: randomUUID(),
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId, status: 'done' }],
    };
    vista.source.observe(snapshot);
    const saved = new SqliteVistaSourceStore(vista.db).sources();
    expect(saved).toHaveLength(1);
    expect(saved[0]!.source.lanes).toEqual([]);
    expect(saved[0]!.source.frozenShotIds).toBeNull();
  });

  it('only accepts a changed session for the Lane that acknowledged the reset', () => {
    const snapshot = control(vista.registry);
    const other = structuredClone(snapshot.lanes[0]!);
    other.laneId = randomUUID();
    other.score!.laneId = other.competitionState!.laneId = other.laneId;
    other.assignment = null;
    const previousSession = randomUUID();
    other.score!.sessionId = other.competitionState!.sessionId = previousSession;
    snapshot.lanes.push(other);
    snapshot.competitions[0]!.laneIds.push(other.laneId);
    vista.source.observe(snapshot);
    snapshot.lastCommand = {
      commandId: randomUUID(),
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId, status: 'done' }],
    };
    other.score!.sessionId = other.competitionState!.sessionId = randomUUID();
    vista.source.observe(snapshot);
    const saved = new SqliteVistaSourceStore(vista.db).sources();
    expect(saved).toHaveLength(2);
    const latest = saved[1]!.source;
    expect(latest.lanes[1]!.competitionState!.sessionId).toBe(previousSession);
    expect(latest.reason).toContain('unconfirmed Lane session replacement');
  });

  it('offers an acknowledged reset as a new selectable incarnation without overwriting the prior subject', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    const first = await vista.source.snapshot(`${competitionId}:relay`);
    const replacement = randomUUID();
    snapshot.lanes[0]!.competitionState!.sessionId = replacement;
    snapshot.lanes[0]!.score!.sessionId = replacement;
    vista.source.observe(snapshot);
    expect(vista.source.catalog().subjects[0]!.availability).toBe('unsupported');
    const commandId = randomUUID();
    snapshot.lastCommand = {
      commandId,
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId, status: 'done' }],
    };
    vista.source.observe(snapshot);
    const newSubject = vista.source
      .catalog()
      .subjects.find((subject) => subject.id.includes(':reset:') && subject.id.endsWith(':relay'))!;
    expect(newSubject.label).toContain('Reset');
    const reset = await vista.source.snapshot(newSubject.id);
    expect(reset.subjectId).not.toBe(first.subjectId);
    expect(reset.generation).not.toBe(first.generation);
    expect(reset.participants[0]!.shots).toEqual([]);
  });

  it('uses the newest subject when a competition is reported again during a reset observation', () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    const commandId = randomUUID();
    snapshot.lastCommand = {
      commandId,
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId, status: 'done' }],
    };
    // The last report is older than the second. It must not replace the current run or freeze it again.
    const original = snapshot.competitions[0]!;
    snapshot.competitions.push({ ...original, publishedAt }, original);
    vista.source.observe(snapshot);
    const rows = new SqliteVistaSourceStore(vista.db).sources();
    expect(rows).toMatchObject([
      { id: competitionId, source: { frozenShotIds: [], competition: { publishedAt: startedAt } } },
      { id: `${competitionId}:reset:${commandId}`, source: { frozenShotIds: null, competition: { publishedAt } } },
    ]);
  });

  it('does not reopen an archived run when its reset is replayed after another reset', () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    const observeReset = (commandId: string, at: string) => {
      snapshot.lastCommand = {
        commandId,
        competitionId,
        action: 'reset-session',
        success: true,
        lanes: [{ laneId, status: 'done' }],
      };
      snapshot.lanes[0]!.score!.publishedAt = at;
      vista.source.observe(snapshot);
    };
    const first = randomUUID();
    const second = randomUUID();
    observeReset(first, publishedAt);
    observeReset(second, '2026-09-11T00:00:02.000Z');
    const store = new SqliteVistaSourceStore(vista.db);
    const before = store.sources();
    expect(before).toHaveLength(3);
    expect(before[1]!.source.frozenShotIds).toEqual([]);

    const later = '2026-09-11T00:00:03.000Z';
    observeReset(first, later);
    const after = store.sources();
    expect(after).toHaveLength(3);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(after[2]!.source).toMatchObject({ resetCommandId: second, frozenShotIds: null });
    expect(after[2]!.source.lanes[0]!.score!.publishedAt).toBe(later);
  });

  it('isolates an acknowledged same-session reset, later shots and delayed pre-reset replays', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    const oldShot = { ...shot(), mode: 'SIGHTING' as const, stageIndex: 0, scored: false, isRecorded: false };
    vista.journal.append(oldShot);
    const original = await vista.source.snapshot(`${competitionId}:relay`);
    const resetAt = '2026-09-11T00:00:02.000Z';
    snapshot.lanes[0]!.score!.publishedAt = resetAt;
    const commandId = randomUUID();
    snapshot.lastCommand = {
      commandId,
      action: 'reset-session',
      competitionId,
      success: true,
      lanes: [{ laneId, status: 'done', acknowledgedAt: resetAt }],
    };
    vista.source.observe(snapshot);
    const newSubject = vista.source
      .catalog()
      .subjects.find((subject) => subject.id.includes(':reset:') && subject.id.endsWith(':relay'))!;
    expect(newSubject).toBeDefined();
    const cleared = await vista.source.snapshot(newSubject.id);
    expect(cleared.participants[0]!.shots).toEqual([]);
    expect(cleared.participants[0]!.historyComplete).toBe(true);
    expect(snapshot.lanes[0]!.competitionState!.sessionId).toBe(sessionId);

    const newAt = '2026-09-11T00:00:03.000Z';
    const newShot = {
      ...oldShot,
      id: randomUUID(),
      shotId: randomUUID(),
      publishedAt: new Date(newAt),
      firedAt: new Date(newAt),
    };
    vista.journal.append(newShot);
    snapshot.competitions[0]!.phase = 'SIGHTING';
    snapshot.competitions[0]!.publishedAt = newAt;
    snapshot.lanes[0]!.competitionState!.phase = 'SIGHTING';
    snapshot.lanes[0]!.competitionState!.currentSeries.shotsRecorded = 1;
    snapshot.lanes[0]!.competitionState!.publishedAt = newAt;
    vista.source.observe(snapshot);
    const continued = await vista.source.snapshot(newSubject.id);
    expect(continued.participants[0]!.shots.map((shot) => shot.id)).toEqual([newShot.shotId]);
    expect(continued.participants[0]!.historyComplete).toBe(true);
    expect(continued.generation).toBe(cleared.generation);
    expect((await vista.source.snapshot(`${competitionId}:relay`)).participants[0]!.shots).toEqual(
      original.participants[0]!.shots,
    );

    vista.journal.append({
      ...oldShot,
      id: randomUUID(),
      isReplay: true,
      publishedAt: new Date('2026-09-11T00:00:04.000Z'),
    });
    vista.journal.append({
      ...oldShot,
      id: randomUUID(),
      shotId: randomUUID(),
      isReplay: true,
      publishedAt: new Date('2026-09-11T00:00:04.000Z'),
      firedAt: new Date('2026-09-11T00:00:01.000Z'),
    });
    expect((await vista.source.snapshot(newSubject.id)).participants[0]!.shots.map((shot) => shot.id)).toEqual([
      newShot.shotId,
    ]);
    expect((await vista.source.snapshot(`${competitionId}:relay`)).participants[0]!.shots).toEqual(
      original.participants[0]!.shots,
    );
    const restarted = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaRecordSources(vista.db),
      vista.registry,
      vista.journal,
      vista.boardsForVista,
      { ...identity, bootId: 'restart' },
      () => vista.checkedAt,
    );
    expect((await restarted.snapshot(newSubject.id)).participants[0]!.shots.map((shot) => shot.id)).toEqual([
      newShot.shotId,
    ]);
  });

  it.each([false, true])('freezes previous reserve continuity at reset (snapshot=%s)', async (captured) => {
    const snapshot = control(vista.registry, 'AR60');
    vista.source.observe(snapshot);
    const firstReserve = randomUUID();
    vista.recordTransfer(vista.transferBundle(snapshot, firstReserve));
    const moved = vista.movedLane(snapshot, firstReserve);
    snapshot.lanes.push(moved);
    snapshot.competitions[0]!.laneIds.push(firstReserve);
    snapshot.competitions[0]!.transferredSourceLaneIds = [laneId];
    const sighting = { ...shot(), mode: 'SIGHTING' as const, stageIndex: 0, scored: false, isRecorded: false };
    vista.journal.append(sighting);
    moved.competitionState!.currentSeries.shotsRecorded = 1;
    moved.competitionState!.publishedAt = publishedAt;
    vista.source.observe(snapshot);
    if (captured) await vista.source.snapshot(`${competitionId}:relay`);
    const commandId = randomUUID();
    const resetAt = '2026-09-11T00:00:02.000Z';
    moved.score!.publishedAt = resetAt;
    moved.competitionState!.currentSeries.shotsRecorded = 0;
    moved.competitionState!.publishedAt = resetAt;
    snapshot.lastCommand = {
      commandId,
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId: firstReserve, status: 'done', acknowledgedAt: resetAt }],
    };
    vista.source.observe(snapshot);
    snapshot.lanes = [moved];
    fire(snapshot);
    const laterAt = '2026-09-11T00:00:03.000Z';
    snapshot.competitions[0]!.publishedAt = laterAt;
    moved.competitionState!.publishedAt = laterAt;
    moved.score!.publishedAt = laterAt;
    const secondReserve = randomUUID();
    vista.recordTransfer(vista.transferBundle(snapshot, secondReserve));
    snapshot.lanes.push(vista.movedLane(snapshot, secondReserve));
    snapshot.competitions[0]!.laneIds.push(secondReserve);
    snapshot.competitions[0]!.transferredSourceLaneIds = [laneId, firstReserve];
    vista.source.observe(snapshot);
    for (const restarted of [false, true]) {
      if (restarted)
        vista.source = new DirectorVistaSource(
          new SqliteVistaSourceStore(vista.db),
          vistaRecordSources(vista.db),
          vista.registry,
          vista.journal,
          vista.boardsForVista,
          identity,
          () => vista.checkedAt,
        );
      const archived = await vista.source.snapshot(`${competitionId}:relay`);
      expect(archived.participants).toHaveLength(1);
      expect(archived.participants[0]).toMatchObject({ id: participantId, laneId: firstReserve });
      expect(archived.participants[0]!.shots.map((shot) => shot.id)).toEqual([sighting.shotId]);
      const current = await vista.source.snapshot(`${competitionId}:reset:${commandId}:relay`);
      expect(current.participants).toHaveLength(1);
      expect(current.participants[0]).toMatchObject({ id: participantId, laneId: secondReserve, total: 10.4 });
    }
  });

  it.each([false, true])('reports legacy reset archives without operation evidence (snapshot=%s)', async (captured) => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    if (captured) await vista.source.snapshot(`${competitionId}:relay`);
    snapshot.lanes[0]!.score!.publishedAt = publishedAt;
    snapshot.lastCommand = {
      commandId: randomUUID(),
      competitionId,
      action: 'reset-session',
      success: true,
      lanes: [{ laneId, status: 'done', acknowledgedAt: publishedAt }],
    };
    vista.source.observe(snapshot);
    const row = vista.db
      .prepare('SELECT source_json FROM vista_competition_sources WHERE id = ?')
      .get(competitionId) as {
      source_json: string;
    };
    const legacy = JSON.parse(row.source_json);
    delete legacy.frozenOperations;
    vista.db
      .prepare('UPDATE vista_competition_sources SET source_json = ? WHERE id = ?')
      .run(JSON.stringify(legacy), competitionId);
    vista.source = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaRecordSources(vista.db),
      vista.registry,
      vista.journal,
      vista.boardsForVista,
      identity,
      () => vista.checkedAt,
    );
    expect(vista.source.catalog().subjects.find((subject) => subject.id === `${competitionId}:relay`)).toMatchObject({
      availability: 'unsupported',
      reason: expect.stringContaining('operation history at its reset boundary'),
    });
    await expect(vista.source.snapshot(`${competitionId}:relay`)).rejects.toThrow(
      'operation history at its reset boundary',
    );
  });

  it('does not create reset incarnations for older competitions sharing the same physical Lane', () => {
    const old = control(vista.registry);
    vista.source.observe(old);
    const next = control(vista.registry);
    const nextCompetition = randomUUID();
    next.competitions[0]!.competitionId = nextCompetition;
    next.lanes[0]!.competitionState!.competitionId = nextCompetition;
    next.lanes[0]!.score!.competitionId = nextCompetition;
    next.lanes[0]!.assignment!.competitionId = nextCompetition;
    next.competitions.push(old.competitions[0]!);
    vista.source.observe(next);
    next.lanes[0]!.score!.publishedAt = '2026-09-11T00:00:02.000Z';
    next.lastCommand = {
      commandId: randomUUID(),
      action: 'reset-session',
      competitionId: nextCompetition,
      success: true,
      lanes: [{ laneId, status: 'done' }],
    };
    vista.source.observe({ ...next, lastCommand: { ...next.lastCommand, competitionId } });
    expect(vista.source.catalog().subjects.filter((subject) => subject.id.includes(':reset:'))).toHaveLength(0);
    vista.source.observe(next);
    expect(
      vista.source
        .catalog()
        .subjects.map((subject) => subject.id)
        .filter((id) => id.includes(':reset:')),
    ).toEqual([expect.stringContaining(nextCompetition)]);
  });

  it('reads the saved subjects once per MQTT observation, however many competitions it reports', () => {
    const store = new SqliteVistaSourceStore(vista.db);
    let reads = 0;
    const counted = new Proxy(store, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          // Each of these parses every saved subject's source JSON.
          if (property === 'rows' || property === 'sources') reads += 1;
          return (value as (...values: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    vista.source = new DirectorVistaSource(
      counted,
      vistaRecordSources(vista.db),
      vista.registry,
      vista.journal,
      vista.boardsForVista,
      identity,
      () => vista.checkedAt,
    );
    const snapshot = control(vista.registry);
    for (let index = 0; index < 3; index++) {
      const competition = { ...snapshot.competitions[0]!, competitionId: randomUUID() };
      snapshot.competitions.push(competition);
    }
    reads = 0;
    vista.source.observe(snapshot);
    vista.source.observe(snapshot);
    expect(reads).toBe(2);
    expect(vista.source.catalog().subjects).toHaveLength(4);
  });
});
