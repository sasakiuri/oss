// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ReserveLaneTransferService } from '@/main/modules/reserve-lane-transfers/application/ReserveLaneTransferService';
import { ReserveTransferDataGuard } from '@/main/modules/reserve-lane-transfers/application/ReserveTransferDataGuard';
import type { IReserveTransferTransport } from '@/main/modules/reserve-lane-transfers/domain/IReserveTransferTransport';
import { SqliteReserveTransferRepository } from '@/main/modules/reserve-lane-transfers/infra/SqliteReserveTransferRepository';
import type {
  ReserveLaneTransferBundle,
  ReserveLaneTransferRequest,
} from '@sasakiuri/saika-protocol/ReserveLaneTransfer';

import { migratedDatabase } from '../../../../helpers/database';

const request: ReserveLaneTransferRequest = {
  id: '11111111-1111-4111-8111-111111111111',
  competitionId: '22222222-2222-4222-8222-222222222222',
  sourceLaneId: '33333333-3333-4333-8333-333333333333',
  destinationLaneId: '44444444-4444-4444-8444-444444444444',
  officialName: 'Jury',
  statement: 'IR 12',
};
const bundle: ReserveLaneTransferBundle = {
  version: 1,
  request,
  sourceSafetyStopId: '55555555-5555-4555-8555-555555555555',
  capturedAt: '2026-09-07T00:00:00Z',
  summary: {
    athleteId: 'athlete',
    athleteName: 'Alex',
    matchShots: 1,
    totalScoreX10: 100,
    remainingSeconds: 240,
    rulePackFingerprint: 'a'.repeat(64),
  },
  competitionJson: '{}',
  sessionJson: '{}',
  assignmentJson: '{}',
  digest: 'b'.repeat(64),
};
const databases: Database.Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
function fixture() {
  const db = migratedDatabase();
  databases.push(db);
  const repository = new SqliteReserveTransferRepository(db);
  const transport: IReserveTransferTransport = {
    transfer: vi.fn(async () => bundle),
    resume: vi.fn(async () => undefined),
    resumeMatch: vi.fn(async () => undefined),
  };
  return {
    db,
    repository,
    transport,
    service: new ReserveLaneTransferService(repository, transport),
    guard: new ReserveTransferDataGuard(repository),
  };
}
describe('ReserveLaneTransferService', () => {
  it('lists transfers in filing order and keeps a failed attempt separate from the prepared snapshot', async () => {
    const f = fixture();
    expect(f.service.workspace(request.competitionId)).toEqual([]);
    vi.mocked(f.transport.transfer).mockRejectedValueOnce(new Error('Offline'));
    await expect(f.service.prepare(request)).rejects.toThrow('Offline');
    const waiting = { ...request, id: '77777777-7777-4777-8777-777777777777' };
    f.repository.create(waiting);
    expect(f.service.workspace(request.competitionId)).toMatchObject([
      { request, bundle: null },
      { request: waiting, bundle: null },
    ]);
    f.repository.append({
      id: '88888888-8888-4888-8888-888888888888',
      transferId: waiting.id,
      operation: 'CANCELLED',
      recordedAt: '2026-09-07T00:00:05Z',
      detail: { id: waiting.id, officialName: 'Jury', statement: 'Cancel' },
    });
    await f.service.prepare(request);
    const load = vi.spyOn(f.repository, 'entriesByTransfer');
    expect(f.service.workspace(request.competitionId)).toMatchObject([
      { request, bundle: { digest: bundle.digest, summary: bundle.summary } },
      { request: waiting, bundle: null },
    ]);
    expect(load).toHaveBeenCalledExactlyOnceWith([request.id, waiting.id]);
    expect(f.repository.entries(request.id).map((entry) => entry.operation)).toEqual([
      'ATTEMPTED',
      'FAILED',
      'ATTEMPTED',
      'SOURCE_PREPARED',
    ]);
    expect(f.repository.entries(waiting.id).map((entry) => entry.operation)).toEqual(['CANCELLED']);
  });

  it('retries only unfinished steps after an uncertain retirement ACK, keeps data on hold and resumes by a separate grant', async () => {
    const f = fixture();
    const context = { competitionId: request.competitionId, operation: 'CLEAR_COMPETITION_DATA' as const };
    await f.service.prepare(request);
    expect(() => f.guard.assertAllowed(context)).toThrow(/pending reserve transfer/);
    let retirementAttempts = 0;
    vi.mocked(f.transport.transfer).mockImplementation(async ({ transfer }) => {
      if (transfer.operation === 'CANCEL_SOURCE' && retirementAttempts > 0)
        throw new Error('Source retirement already completed');
      if (transfer.operation === 'RETIRE_SOURCE' && retirementAttempts++ === 0) throw new Error('ACK lost');
      return bundle;
    });
    const input = { id: request.id, expectedDigest: bundle.digest, confirmed: true as const };
    await expect(f.service.complete(input)).rejects.toThrow('ACK lost');
    expect(f.repository.entries(request.id).some((entry) => entry.operation === 'TARGET_ACTIVE')).toBe(false);
    await expect(f.service.cancel({ id: request.id, officialName: 'Jury', statement: 'Cancel' })).rejects.toThrow(
      /retirement/,
    );
    await new ReserveLaneTransferService(f.repository, f.transport).complete(input);
    const operations = vi.mocked(f.transport.transfer).mock.calls.map(([argument]) => argument.transfer.operation);
    expect(operations).toEqual([
      'PREPARE_SOURCE',
      'STAGE_TARGET',
      'RETIRE_SOURCE',
      'CANCEL_SOURCE',
      'RETIRE_SOURCE',
      'ACTIVATE_TARGET',
    ]);
    expect(() => f.guard.assertAllowed(context)).not.toThrow();
    expect(f.transport.resume).not.toHaveBeenCalled();
    const grant = {
      id: crypto.randomUUID(),
      transferId: request.id,
      remainingSeconds: 540,
      unlimitedSightingShots: true,
      officialName: 'Jury',
      statement: '6.10.9: remaining time plus 5 minutes',
    };
    vi.mocked(f.transport.resume).mockRejectedValueOnce(new Error('STOP not cleared'));
    await expect(f.service.resume(grant)).rejects.toThrow('STOP not cleared');
    await expect(f.service.resume({ ...grant, remainingSeconds: 600 })).rejects.toThrow(/without changing/);
    await f.service.resume(grant);
    await f.service.resumeMatch(request.id);
    await f.service.resumeMatch(request.id);
    expect(f.transport.resumeMatch).toHaveBeenCalledOnce();
    const entries = f.repository.entries(request.id);
    expect(
      entries
        .filter((entry) => entry.operation === 'RESUMED' || entry.operation === 'MATCH_RESUMED')
        .map(({ operation, detail }) => ({ operation, detail })),
    ).toEqual([
      { operation: 'RESUMED', detail: null },
      { operation: 'MATCH_RESUMED', detail: null },
    ]);
    expect(f.service.workspace(request.competitionId)).toStrictEqual([
      {
        request,
        bundle: { summary: bundle.summary, digest: bundle.digest },
        operations: entries.map(({ operation }) => operation),
        recordedGrant: grant,
      },
    ]);
    expect(entries.find((entry) => entry.operation === 'RESUME_AUTHORIZED')?.detail).toEqual(grant);
    expect(entries.find((entry) => entry.operation === 'FAILED')?.detail).toEqual({
      operation: 'SOURCE_RETIRED',
      reason: 'ACK lost',
    });

    expect(() => f.db.exec('DELETE FROM reserve_lane_transfer_events')).toThrow(/append-only/);
  });

  it.each(['wrong transfer', 'missing detail', 'bad duration', 'changed on parsing', 'missing envelope'])(
    'isolates a corrupt resume grant (%s) without changing the journal or sending a command',
    async (failure) => {
      const f = fixture();
      await f.service.prepare(request);
      await f.service.complete({ id: request.id, expectedDigest: bundle.digest, confirmed: true });
      const other = { ...request, id: crypto.randomUUID() };
      f.repository.create(other);
      const grant = {
        id: crypto.randomUUID(),
        transferId: request.id,
        officialName: 'Jury',
        statement: 'IR 2',
        remainingSeconds: 60,
        unlimitedSightingShots: true,
      };
      const otherGrant = { ...grant, id: crypto.randomUUID(), transferId: other.id };
      const recordedAt = new Date().toISOString();
      const operation = 'RESUME_AUTHORIZED';
      const details: Record<string, unknown> = {
        'wrong transfer': otherGrant,
        'bad duration': { ...grant, remainingSeconds: 0 },
        'changed on parsing': { ...grant, officialName: ' Jury ' },
      };
      const id = crypto.randomUUID();
      const raw = JSON.stringify(
        failure === 'missing envelope'
          ? null
          : { id, transferId: request.id, recordedAt, operation, detail: details[failure] },
      );
      f.db
        .prepare(
          'INSERT INTO reserve_lane_transfer_events (id, transfer_id, operation, entry_json) VALUES (?, ?, ?, ?)',
        )
        .run(id, request.id, operation, raw);
      f.repository.append({ id: crypto.randomUUID(), transferId: other.id, recordedAt, operation, detail: otherGrant });
      expect(f.service.workspace(request.competitionId)).toMatchObject([
        { request, recordedGrant: null },
        { request: other, recordedGrant: otherGrant },
      ]);
      await expect(f.service.resume(grant)).rejects.toThrow(/invalid recorded resume grant/i);
      f.repository.append({
        id: crypto.randomUUID(),
        transferId: request.id,
        recordedAt,
        operation: 'RESUMED',
        detail: null,
      });
      await expect(f.service.resumeMatch(request.id)).rejects.toThrow(/invalid recorded resume grant/i);
      expect(f.transport.resume).not.toHaveBeenCalled();
      expect(f.transport.resumeMatch).not.toHaveBeenCalled();
      expect(f.db.prepare('SELECT entry_json FROM reserve_lane_transfer_events WHERE id = ?').get(id)).toEqual({
        entry_json: raw,
      });
    },
  );

  it('requires snapshot confirmation and permits cancellation before source retirement is attempted', async () => {
    const f = fixture();
    await f.service.prepare(request);
    await expect(
      f.service.complete({ id: request.id, expectedDigest: 'c'.repeat(64), confirmed: true }),
    ).rejects.toThrow(/Confirm/);
    await f.service.cancel({ id: request.id, officialName: 'Jury', statement: 'Keep original Lane' });
    await expect(
      f.service.complete({ id: request.id, expectedDigest: bundle.digest, confirmed: true }),
    ).rejects.toThrow(/cancelled/);
    expect(vi.mocked(f.transport.transfer).mock.calls.map(([input]) => input.transfer.operation)).toEqual([
      'PREPARE_SOURCE',
      'CANCEL_SOURCE',
    ]);
    expect(() =>
      f.guard.assertAllowed({ competitionId: request.competitionId, operation: 'CLEAR_COMPETITION_DATA' }),
    ).not.toThrow();
  });
});
