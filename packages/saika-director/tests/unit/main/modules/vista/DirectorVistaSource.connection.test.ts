// SPDX-License-Identifier: MIT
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
  publishedAt,
  shot,
  startedAt,
  vistaOperationSources,
} from '../../../../helpers/vista/directorVistaFixture';

// Director Vista source: restoration, reconnection and clocks.
describe('Director Vista source', () => {
  const vista = useDirectorVistaFixture();

  it('waits for the scheduled start and advances the same timer without another MQTT observation', async () => {
    const snapshot = control(vista.registry);
    fire(snapshot);
    const startsAt = vista.checkedAt + 3000;
    snapshot.competitions[0]!.activeTimer!.timerStartAt = new Date(startsAt).toISOString();
    vista.source.observe(snapshot);
    const scheduled = await vista.source.snapshot(`${competitionId}:relay`);
    expect(scheduled.clock).toMatchObject({ state: 'stopped', label: 'Scheduled', remainingMs: 2_700_000 });
    expect(scheduled.participants[0]!.clock).toEqual(scheduled.clock);
    vista.checkedAt += 2000;
    const waiting = await vista.source.snapshot(`${competitionId}:relay`);
    expect(waiting.clock).toEqual(scheduled.clock);
    expect(waiting.revision).toBe(scheduled.revision);

    vista.checkedAt = startsAt;
    const running = await vista.source.snapshot(`${competitionId}:relay`);
    expect(running.clock).toMatchObject({ state: 'running', remainingMs: 2_700_000, sampledAt: startsAt });
    expect(running.clock!.generation).toBe(scheduled.clock!.generation);
    expect(running.clock!.revision).toBeGreaterThan(scheduled.clock!.revision);
    expect(running.revision).toBeGreaterThan(scheduled.revision);
    expect(running.participants[0]!.clock).toEqual(running.clock);
    vista.checkedAt += 2000;
    const elapsed = await vista.source.snapshot(`${competitionId}:relay`);
    expect(elapsed.clock).toEqual(running.clock);
    expect(elapsed.clock!.remainingMs - (elapsed.capturedAt - elapsed.clock!.sampledAt)).toBe(2_698_000);
    expect(elapsed.revision).toBe(running.revision);
  });

  it('keeps the selected competition after Lane reuse and source restart', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    vista.journal.append(shot());
    fire(snapshot);
    vista.source.observe(snapshot);
    const first = await vista.source.snapshot(`${competitionId}:relay`);
    const next = control(vista.registry);
    const nextId = randomUUID();
    next.competitions[0]!.competitionId = nextId;
    next.lanes[0]!.competitionState!.competitionId = nextId;
    vista.source.observe(next);
    vista.source = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaOperationSources(vista.db),
      vista.registry,
      vista.journal,
      { getSnapshot: vista.board },
      { ...identity, bootId: 'restarted' },
      () => vista.checkedAt,
      async () => [],
    );
    const restored = await vista.source.snapshot(`${competitionId}:relay`);
    expect(restored.generation).toBe(first.generation);
    expect(restored.participants[0]).toMatchObject({ ...first.participants[0], dataState: 'stale', clock: null });
    expect(vista.source.catalog().subjects).toHaveLength(2);
  });

  it('requires a fresh upstream observation before restoring unfinished sources as live', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    vista.journal.append(shot());
    fire(snapshot);
    vista.source.observe(snapshot);
    const live = await vista.source.snapshot(`${competitionId}:relay`);
    const restarted = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaOperationSources(vista.db),
      vista.registry,
      vista.journal,
      { getSnapshot: vista.board },
      { ...identity, bootId: 'restarted' },
      () => vista.checkedAt,
      async () => [],
    );

    const unconfirmed = await restarted.snapshot(`${competitionId}:relay`);
    expect(unconfirmed.participants[0]).toMatchObject({
      ...live.participants[0],
      dataState: 'stale',
      clock: null,
    });
    expect(unconfirmed.clock).toBeNull();
    expect(unconfirmed.generation).toBe(live.generation);
    restarted.observe(snapshot);
    const confirmed = await restarted.snapshot(`${competitionId}:relay`);
    expect(confirmed.participants).toEqual(live.participants);
    expect(confirmed.clock).toEqual(live.clock);
  });

  it.each(['restart', 'reconnect'] as const)(
    'requires each Lane state and score to be reconfirmed after %s',
    async (recovery) => {
      const snapshot = control(vista.registry);
      vista.source.observe(snapshot);
      vista.journal.append(shot());
      fire(snapshot);
      const other = structuredClone(snapshot.lanes[0]!);
      other.laneId = randomUUID();
      other.competitionState!.laneId = other.laneId;
      other.competitionState!.sessionId = randomUUID();
      other.score!.laneId = other.laneId;
      other.score!.sessionId = other.competitionState!.sessionId;
      other.assignment!.laneId = other.laneId;
      other.assignment!.athlete!.id = randomUUID();
      snapshot.competitions[0]!.laneIds.push(other.laneId);
      snapshot.lanes.push(other);
      vista.source.observe(snapshot);
      const live = await vista.source.snapshot(`${competitionId}:relay`);
      expect(live.participants.map((participant) => participant.dataState)).toEqual(['live', 'live']);
      expect(live.clock?.state).toBe('running');

      if (recovery === 'restart')
        vista.source = new DirectorVistaSource(
          new SqliteVistaSourceStore(vista.db),
          vistaOperationSources(vista.db),
          vista.registry,
          vista.journal,
          { getSnapshot: vista.board },
          { ...identity, bootId: 'restarted' },
          () => vista.checkedAt,
          async () => [],
        );
      else vista.source.observe({ ...snapshot, connected: false });

      // Reconnection clears the MQTT read model; the retained competition can arrive before Lane topics.
      vista.source.observe({ ...snapshot, lanes: [] });
      const waiting = await vista.source.snapshot(`${competitionId}:relay`);
      expect(waiting.participants.map((participant) => participant.dataState)).toEqual(['stale', 'stale']);
      expect(waiting.participants.map((participant) => participant.clock)).toEqual([null, null]);
      expect(waiting.participants.map((participant) => participant.total)).toEqual(
        live.participants.map((participant) => participant.total),
      );
      expect(waiting.clock).toBeNull();

      // A Lane with only one retained stream cannot borrow its other stream from the saved projection.
      for (const incomplete of [
        { ...other, score: null },
        { ...other, competitionState: null },
      ]) {
        vista.source.observe({ ...snapshot, lanes: [snapshot.lanes[0]!, incomplete] });
        const partial = await vista.source.snapshot(`${competitionId}:relay`);
        expect(partial.participants.map((participant) => participant.dataState)).toEqual(['live', 'stale']);
        expect(partial.participants[0]!.clock).toEqual(live.participants[0]!.clock);
        expect(partial.participants[1]!.clock).toBeNull();
        expect(partial.clock).toBeNull();
      }

      // Valid retained publications need not have newer timestamps than the saved projection.
      vista.source.observe(snapshot);
      const recovered = await vista.source.snapshot(`${competitionId}:relay`);
      expect(recovered.participants).toEqual(live.participants);
      expect(recovered.clock).toEqual(live.clock);
    },
  );

  it('certifies a saved finish only after matching final state and score boundaries', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    vista.journal.append(shot());
    fire(snapshot);
    snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
    snapshot.competitions[0]!.finishedAt = publishedAt;
    vista.source.observe(snapshot);
    expect((await vista.source.snapshot(`${competitionId}:relay`)).participants[0]!.dataState).toBe('stale');
    const finishCommand = randomUUID();
    snapshot.lanes[0]!.competitionState!.phase = 'FINISHED';
    snapshot.lanes[0]!.competitionState!.finalSnapshotCommandId = finishCommand;
    snapshot.lanes[0]!.score!.finalSnapshotCommandId = finishCommand;
    vista.source.observe(snapshot);
    const saved = await vista.source.snapshot(`${competitionId}:relay`);
    expect(saved.finished).toBe(true);
    expect(saved.participants[0]).toMatchObject({ dataState: 'saved', historyComplete: true });
    vista.source.observe({
      connected: false,
      brokerUrl: null,
      activeCompetitionId: null,
      lanes: [],
      competitions: [],
      lastCommand: null,
    });
    const restarted = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaOperationSources(vista.db),
      vista.registry,
      vista.journal,
      { getSnapshot: vista.board },
      { ...identity, bootId: 'restarted' },
      () => vista.checkedAt,
      async () => [],
    );
    expect(await restarted.snapshot(`${competitionId}:relay`)).toEqual(saved);
  });

  it.each(['interruption', 'safety-stop', 'safety-stop-without-clock'])(
    'keeps unaffected participant clocks running during another Lane %s',
    async (pauseKind) => {
      const snapshot = control(vista.registry);
      fire(snapshot);
      const paused = structuredClone(snapshot.lanes[0]!);
      paused.laneId = randomUUID();
      paused.competitionState!.laneId = paused.laneId;
      paused.assignment!.laneId = paused.laneId;
      paused.assignment!.athlete!.id = randomUUID();
      paused.score!.laneId = paused.laneId;
      paused.competitionState!.interruption = {
        interruptionId: randomUUID(),
        status: 'PAUSED',
        pausedAt: publishedAt,
        capturedAt: publishedAt,
        capturedRemainingSeconds: 2600,
        capturedTotalSeconds: 2700,
        resumeAt: null,
        authorizedRemainingSeconds: null,
        unlimitedSightingShots: null,
      };
      if (pauseKind !== 'interruption') {
        delete paused.competitionState!.interruption;
        paused.safetyState = {
          laneId: paused.laneId,
          status: 'STOPPED',
          safetyStopId: randomUUID(),
          reason: 'Target fault',
          stoppedBy: 'Official',
          stoppedAt: publishedAt,
          timerSnapshot:
            pauseKind === 'safety-stop'
              ? { competitionId, remainingSeconds: 2600, totalSeconds: 2700, frozenAt: publishedAt }
              : null,
          clearedBy: null,
          clearanceReason: null,
          clearedAt: null,
          publishedAt,
        };
      }
      snapshot.competitions[0]!.laneIds.push(paused.laneId);
      snapshot.lanes.push(paused);
      vista.source.observe(snapshot);

      const projected = await vista.source.snapshot(`${competitionId}:relay`);
      expect(projected.clock).toBeNull();
      const pausedClock = projected.participants.find((participant) => participant.laneId === paused.laneId)!.clock;
      const stoppedClock = expect.objectContaining({ state: 'stopped', remainingMs: 2_600_000 });
      expect(pausedClock).toEqual(pauseKind === 'safety-stop-without-clock' ? null : stoppedClock);
      expect(projected.participants.find((participant) => participant.laneId === laneId)!.clock).toMatchObject({
        state: 'running',
        remainingMs: 2_700_000,
      });
    },
  );

  it.each(['STOPPED', 'CLEAR'] as const)(
    'retains the latest %s safety clock after delayed Lane state',
    async (status) => {
      const snapshot = control(vista.registry);
      fire(snapshot);
      const lane = snapshot.lanes[0]!;
      lane.safetyState = {
        laneId,
        status,
        safetyStopId: randomUUID(),
        reason: 'Target fault',
        stoppedBy: 'Official',
        stoppedAt: publishedAt,
        timerSnapshot: { competitionId, remainingSeconds: 2600, totalSeconds: 2700, frozenAt: publishedAt },
        clearedBy: status === 'CLEAR' ? 'Official' : null,
        clearanceReason: status === 'CLEAR' ? 'Target ready' : null,
        clearedAt: status === 'CLEAR' ? publishedAt : null,
        publishedAt,
      };
      vista.source.observe(snapshot);
      const latest = await vista.source.snapshot(`${competitionId}:relay`);
      lane.safetyState = {
        ...lane.safetyState,
        status: status === 'STOPPED' ? 'CLEAR' : 'STOPPED',
        publishedAt: startedAt,
      };
      vista.source.observe(snapshot);
      const delayed = await vista.source.snapshot(`${competitionId}:relay`);
      expect(delayed.participants[0]!.clock).toEqual(latest.participants[0]!.clock);
      expect(delayed.clock).toEqual(latest.clock);
      expect(delayed.revision).toBe(latest.revision);
    },
  );

  it.each(['RUNNING_MATCH', 'SIGHTING'] as const)(
    'holds the authorized %s timer until its scheduled resume',
    async (status) => {
      const snapshot = control(vista.registry);
      fire(snapshot);
      const startsAt = vista.checkedAt + 3000;
      snapshot.lanes[0]!.competitionState!.interruption = {
        interruptionId: randomUUID(),
        status,
        pausedAt: publishedAt,
        capturedAt: publishedAt,
        capturedRemainingSeconds: 50,
        capturedTotalSeconds: 2700,
        resumeAt: new Date(startsAt).toISOString(),
        authorizedRemainingSeconds: 60,
        unlimitedSightingShots: status === 'SIGHTING',
      };
      vista.source.observe(snapshot);
      const scheduled = await vista.source.snapshot(`${competitionId}:relay`);
      expect(scheduled.participants[0]!.clock).toMatchObject({
        state: 'stopped',
        label: 'Scheduled',
        remainingMs: 60_000,
      });
      vista.checkedAt += 2000;
      const waiting = await vista.source.snapshot(`${competitionId}:relay`);
      expect(waiting.revision).toBe(scheduled.revision);
      expect(waiting.participants[0]!.clock).toEqual(scheduled.participants[0]!.clock);
      vista.checkedAt = startsAt;
      const started = await vista.source.snapshot(`${competitionId}:relay`);
      const clock = started.participants[0]!.clock!;
      expect(clock).toMatchObject({ state: 'running', label: status, remainingMs: 60_000, sampledAt: startsAt });
      expect(clock.generation).toBe(scheduled.participants[0]!.clock!.generation);
      expect(clock.revision).toBeGreaterThan(scheduled.participants[0]!.clock!.revision);
      expect(started.generation).toBe(scheduled.generation);
      expect(started.revision).toBeGreaterThan(scheduled.revision);
      vista.checkedAt += 2000;
      const later = await vista.source.snapshot(`${competitionId}:relay`);
      expect(later.revision).toBe(started.revision);
      expect(later.participants[0]!.clock).toEqual(clock);
      expect(clock.remainingMs - (later.capturedAt - clock.sampledAt)).toBe(58_000);
    },
  );

  it.each(['RUNNING_MATCH', 'PAUSED', 'NONE'] as const)(
    'does not continue a finished Lane interruption clock from %s evidence',
    async (status) => {
      const snapshot = control(vista.registry);
      fire(snapshot);
      const finishedAt = '2026-09-11T00:00:02.000Z';
      const finishCommandId = randomUUID();
      const lane = snapshot.lanes[0]!;
      lane.competitionState!.phase = 'FINISHED';
      lane.competitionState!.finalSnapshotCommandId = finishCommandId;
      lane.competitionState!.publishedAt = finishedAt;
      lane.score!.finalSnapshotCommandId = finishCommandId;
      if (status !== 'NONE')
        lane.competitionState!.interruption = {
          interruptionId: randomUUID(),
          status,
          pausedAt: publishedAt,
          capturedAt: publishedAt,
          capturedRemainingSeconds: 2600,
          capturedTotalSeconds: 2700,
          resumeAt: status === 'RUNNING_MATCH' ? publishedAt : null,
          authorizedRemainingSeconds: status === 'RUNNING_MATCH' ? 2600 : null,
          unlimitedSightingShots: status === 'RUNNING_MATCH' ? false : null,
        };
      vista.source.observe(snapshot);
      const beforeRangeFinish = await vista.source.snapshot(`${competitionId}:relay`);
      snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
      snapshot.competitions[0]!.finishedAt = finishedAt;
      snapshot.competitions[0]!.publishedAt = finishedAt;
      delete snapshot.competitions[0]!.activeTimer;
      vista.source.observe(snapshot);
      const finished = await vista.source.snapshot(`${competitionId}:relay`);
      expect(finished.participants[0]!.dataState).toBe('saved');
      const stoppedClock = expect.objectContaining({ state: 'stopped', remainingMs: 2_600_000 });
      for (const projected of [beforeRangeFinish, finished]) {
        expect(projected.participants[0]!.clock).toEqual(status !== 'PAUSED' ? null : stoppedClock);
      }
    },
  );
});
