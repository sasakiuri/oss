// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ReserveLaneTransferService } from '@/main/modules/reserve-lane-transfers';
import { SqliteReserveTransferRepository } from '@/main/modules/reserve-lane-transfers/infra/SqliteReserveTransferRepository';
import { vistaDigest } from '@/main/modules/vista/application/directorVistaDefinition';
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
  shot,
  vistaRecordSources,
} from '../../../../helpers/vista/directorVistaFixture';

// Director Vista source: reserve Lane transfers.
describe('Director Vista source', () => {
  const vista = useDirectorVistaFixture();

  it('merges history only after acknowledged reserve transfer and keeps participant/generation identity', async () => {
    const snapshot = control(vista.registry, 'AR60');
    vista.source.observe(snapshot);
    vista.journal.append(shot());
    fire(snapshot);
    vista.source.observe(snapshot);
    const first = await vista.source.snapshot(`${competitionId}:relay`);
    const destination = randomUUID();
    const bundle = vista.transferBundle(snapshot, destination);
    vista.recordTransfer(bundle);
    snapshot.competitions[0]!.laneIds.push(destination);
    snapshot.competitions[0]!.transferredSourceLaneIds = [laneId];
    snapshot.lanes.push(vista.movedLane(snapshot, destination));
    vista.source.observe(snapshot);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.participants).toHaveLength(1);
    expect(result.participants[0]).toMatchObject({
      id: participantId,
      laneId: destination,
      shotCount: 1,
      historyComplete: true,
    });
    expect(result.participants[0]!.shots).toEqual(first.participants[0]!.shots);
    expect(result.generation).toBe(first.generation);
    expect(result.participants[0]!.assignmentRevision).not.toBe(first.participants[0]!.assignmentRevision);
  });

  it('restores the range clock when a stopped source retires and its replacement is confirmed', async () => {
    const snapshot = control(vista.registry, 'AR60');
    vista.source.observe(snapshot);
    vista.journal.append(shot());
    fire(snapshot);
    const destination = randomUUID();
    const moved = vista.movedLane(snapshot, destination);
    snapshot.lanes[0]!.safetyState = {
      laneId,
      status: 'STOPPED',
      safetyStopId: randomUUID(),
      reason: 'Target fault',
      stoppedBy: 'Official',
      stoppedAt: publishedAt,
      timerSnapshot: null,
      clearedBy: null,
      clearanceReason: null,
      clearedAt: null,
      publishedAt,
    };
    vista.source.observe(snapshot);
    expect((await vista.source.snapshot(`${competitionId}:relay`)).clock).toBeNull();

    vista.recordTransfer(vista.transferBundle(snapshot, destination));
    snapshot.competitions[0]!.laneIds.push(destination);
    snapshot.competitions[0]!.transferredSourceLaneIds = [laneId];
    snapshot.lanes.push(moved);
    vista.source.observe(snapshot);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.clock).toMatchObject({ state: 'running', label: 'Stage' });
    expect(result.participants.map((participant) => participant.laneId)).toEqual([destination]);
  });

  it.each(['catalog', 'snapshot'] as const)(
    'accepts the retired source assignment on the next %s read after the transfer commits',
    async (read) => {
      const snapshot = control(vista.registry, 'AR60');
      const destination = vista.addReserve(snapshot);
      vista.source.observe(snapshot);
      const originalShot = shot();
      vista.journal.append(originalShot);
      fire(snapshot);
      vista.source.observe(snapshot);
      const first = await vista.source.snapshot(`${competitionId}:relay`);
      const bundle = vista.transferBundle(snapshot, destination);
      const transfers = new SqliteReserveTransferRepository(vista.db);
      const moved = vista.movedLane(snapshot, destination);
      const activationObservations: Array<{ availability: string; targetActive: boolean }> = [];
      const service = new ReserveLaneTransferService(transfers, {
        transfer: async ({ transfer }) => {
          // Lane clears the source assignment while retiring it, before target activation.
          if (transfer.operation === 'RETIRE_SOURCE') {
            const origin = snapshot.lanes[0]!;
            origin.assignment!.athlete = null;
            origin.assignment!.publishedAt = '2026-09-11T00:00:02.000Z';
            origin.competitionState!.phase = 'FINISHED';
            origin.competitionState!.publishedAt = origin.assignment!.publishedAt;
            vista.source.observe(snapshot);
          }
          if (transfer.operation === 'ACTIVATE_TARGET') {
            snapshot.lanes[1] = moved;
            snapshot.competitions[0]!.transferredSourceLaneIds = [laneId];
            vista.source.observe(snapshot);
            // The target publishes state before Director persists the successful command.
            activationObservations.push({
              availability: vista.source.catalog().subjects[0]!.availability,
              targetActive: transfers.entries(bundle.request.id).some((entry) => entry.operation === 'TARGET_ACTIVE'),
            });
          }
          return bundle;
        },
        resume: vi.fn(),
        resumeMatch: vi.fn(),
      });
      await service.prepare(bundle.request);
      await service.complete({ id: bundle.request.id, expectedDigest: bundle.digest, confirmed: true });
      expect(activationObservations).toEqual([{ availability: 'unsupported', targetActive: false }]);
      expect(transfers.entries(bundle.request.id).find((entry) => entry.operation === 'TARGET_ACTIVE')!.detail).toEqual(
        bundle,
      );
      // These changes were never observed and must not enter the replayed projection.
      moved.assignment!.athlete!.name = 'Unobserved athlete name';
      moved.score!.totalScoreX10 = 999;
      const availability = read === 'catalog' ? vista.source.catalog().subjects[0]!.availability : null;
      expect(availability).toBe(read === 'catalog' ? 'available' : null);
      const result = await vista.source.snapshot(`${competitionId}:relay`);
      expect(result.generation).toBe(first.generation);
      expect(result.participants).toHaveLength(1);
      expect(result.participants[0]).toMatchObject({
        id: participantId,
        name: 'Athlete',
        laneId: destination,
        total: 10.4,
        shotCount: 1,
        historyComplete: true,
        shots: [{ id: originalShot.shotId }],
      });
      const writes = vista.db.prepare('SELECT total_changes() AS count').get();
      expect(vista.source.catalog().subjects[0]!.availability).toBe('available');
      expect((await vista.source.snapshot(`${competitionId}:relay`)).participants).toEqual(result.participants);
      expect(vista.db.prepare('SELECT total_changes() AS count').get()).toEqual(writes);
      vista.source = new DirectorVistaSource(
        new SqliteVistaSourceStore(vista.db),
        vistaRecordSources(vista.db),
        vista.registry,
        vista.journal,
        vista.boardsForVista,
        identity,
        () => vista.checkedAt,
      );
      const restored = await vista.source.snapshot(`${competitionId}:relay`);
      expect(restored.generation).toBe(result.generation);
      expect(restored.participants).toEqual(
        result.participants.map((participant) => ({ ...participant, dataState: 'stale', clock: null })),
      );
    },
  );

  it.each([
    'athlete',
    'session',
    'competition',
    'source Lane',
    'destination Lane',
    'prepared',
    'activated',
    'digest',
    'invalid JSON',
  ] as const)('rejects reserve continuity when the saved %s evidence does not match', async (mismatch) => {
    const snapshot = control(vista.registry, 'AR60');
    const destination = vista.addReserve(snapshot);
    vista.source.observe(snapshot);
    fire(snapshot);
    vista.source.observe(snapshot);
    const bundle = vista.transferBundle(snapshot, destination);
    const evidence = structuredClone(bundle);
    if (mismatch === 'athlete') {
      evidence.summary.athleteId = randomUUID();
      evidence.assignmentJson = JSON.stringify({ competitionId, athlete: { id: evidence.summary.athleteId } });
    }
    if (mismatch === 'session') {
      const anotherSession = randomUUID();
      evidence.competitionJson = JSON.stringify({ id: competitionId, sessionId: anotherSession });
      evidence.sessionJson = JSON.stringify({ id: anotherSession });
    }
    if (mismatch === 'competition') evidence.request.competitionId = randomUUID();
    if (mismatch === 'source Lane') evidence.request.sourceLaneId = randomUUID();
    if (mismatch === 'destination Lane') evidence.request.destinationLaneId = randomUUID();
    if (mismatch === 'invalid JSON') evidence.sessionJson = '{';
    const { digest: _digest, ...content } = evidence;
    evidence.digest = mismatch === 'digest' ? '0'.repeat(64) : vistaDigest(content);
    vista.recordTransfer(bundle, mismatch === 'prepared' ? null : evidence, mismatch === 'activated' ? {} : evidence);
    snapshot.lanes[1] = vista.movedLane(snapshot, destination);
    snapshot.competitions[0]!.transferredSourceLaneIds = [laneId];
    vista.source.observe(snapshot);
    expect(vista.source.catalog().subjects[0]!.availability).toBe('unsupported');
    await expect(vista.source.snapshot(`${competitionId}:relay`)).rejects.toThrow(
      'unconfirmed Lane session replacement',
    );
  });
});
