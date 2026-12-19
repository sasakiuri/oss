import { describe, expect, it } from 'vitest';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes/CompetitionTypeRegistry';
import { registerBuiltinCompetitionTypes } from '@/shared/competitionTypes/registerBuiltinCompetitionTypes';
import { matchSeriesEndShots } from '@/main/domain/roundConfig';
import { MixedTeamTimeoutService } from '@/main/modules/mixed-team-timeouts';
import type {
  IMixedTeamTimeoutRepository,
  MixedTeamTimeoutEntryRecord,
  MixedTeamTimeoutRecord,
} from '@/main/modules/mixed-team-timeouts';

class MemoryRepository implements IMixedTeamTimeoutRepository {
  sessions: MixedTeamTimeoutRecord[] = [];
  appendSession(session: Omit<MixedTeamTimeoutRecord, 'entries'>): void {
    this.sessions.push({ ...session, entries: [] });
  }
  appendEntry(value: MixedTeamTimeoutEntryRecord): void {
    const session = this.sessions.find((candidate) => candidate.id === value.timeoutId)!;
    session.entries.push(value);
  }
  findByCompetition(competitionId: string): MixedTeamTimeoutRecord[] {
    return this.sessions.filter((session) => session.competitionId === competitionId);
  }
  findById(id: string): MixedTeamTimeoutRecord | null {
    return this.sessions.find((session) => session.id === id) ?? null;
  }
}

const competitionId = '11111111-1111-4111-8111-111111111111';
const now = new Date('2026-09-01T00:00:00.000Z');
const competitionTypes = new CompetitionTypeRegistry();
registerBuiltinCompetitionTypes(competitionTypes);
const mixedTeamFinal = { competitionTypeOf: async () => 'ARMIX_FINAL' };

describe('MixedTeamTimeoutService', () => {
  const request = {
    competitionId,
    requestingTeamId: 'USA-A',
    courtesyTeamIds: [],
    requestedByRole: 'COACH' as const,
    requestedByName: 'Coach USA',
    afterShot: 10,
    officialName: 'Jury',
    statement: 'Started',
  };

  it('checks repeat requests against the trimmed team ID', async () => {
    const service = new MixedTeamTimeoutService(new MemoryRepository(), competitionTypes, mixedTeamFinal, () => now);
    const first = await service.start(request);
    await service.close({ timeoutId: first.id, officialName: 'Jury', statement: 'Time' });
    await expect(service.start({ ...request, requestingTeamId: ' USA-A ', afterShot: 15 })).rejects.toThrow(
      'already used',
    );
    expect(await service.list(competitionId)).toHaveLength(1);
  });
  it.each([
    [' USA-A ', ['USA-A'], 'courtesy team'],
    [' ', [], 'team ID'],
    ['USA-A', [' '], 'team ID'],
  ] as const)('rejects inconsistent team IDs for "%s" and %j', async (requestingTeamId, courtesyTeamIds, error) => {
    const service = new MixedTeamTimeoutService(new MemoryRepository(), competitionTypes, mixedTeamFinal, () => now);
    await expect(
      service.start({ ...request, requestingTeamId, courtesyTeamIds: [...courtesyTeamIds] }),
    ).rejects.toThrow(error);
    expect(await service.list(competitionId)).toHaveLength(0);
  });

  it('limits the requesting team to one 30-second timeout but preserves courtesy teams rights', async () => {
    const repository = new MemoryRepository();
    const service = new MixedTeamTimeoutService(repository, competitionTypes, mixedTeamFinal, () => now);
    const first = await service.start({
      competitionId,
      requestingTeamId: 'USA-A',
      courtesyTeamIds: ['JPN-A'],
      requestedByRole: 'COACH',
      requestedByName: 'Coach USA',
      afterShot: 15,
      officialName: 'Jury',
      statement: 'Started',
    });
    expect(Date.parse(first.expiresAt) - Date.parse(first.startedAt)).toBe(30_000);
    await service.close({ timeoutId: first.id, officialName: 'Jury', statement: 'Time' });
    await expect(
      service.start({
        competitionId,
        requestingTeamId: 'USA-A',
        courtesyTeamIds: [],
        requestedByRole: 'ATHLETE',
        requestedByName: 'Athlete USA',
        afterShot: 16,
        officialName: 'Jury',
        statement: 'Again',
      }),
    ).rejects.toThrow('already used');
    await expect(
      service.start({
        competitionId,
        requestingTeamId: 'JPN-A',
        courtesyTeamIds: [],
        requestedByRole: 'COACH',
        requestedByName: 'Coach JPN',
        afterShot: 16,
        officialName: 'Jury',
        statement: 'Own request',
      }),
    ).resolves.toMatchObject({ requestingTeamId: 'JPN-A', durationSeconds: 30 });
  });

  it.each(['ARMIX30', 'AR60_FINAL'])('rejects a timeout after a completed series in %s', async (id) => {
    expect(matchSeriesEndShots(competitionTypes.get(id))).toContain(request.afterShot);
    const service = new MixedTeamTimeoutService(
      new MemoryRepository(),
      competitionTypes,
      { competitionTypeOf: async () => id },
      () => now,
    );
    await expect(service.start(request)).rejects.toThrow('requires a Mixed Team Final');
    expect(await service.list(competitionId)).toHaveLength(0);
  });

  it('rejects requests that are not at a completed round boundary', async () => {
    const service = new MixedTeamTimeoutService(new MemoryRepository(), competitionTypes, mixedTeamFinal, () => now);
    await expect(
      service.start({
        competitionId,
        requestingTeamId: 'USA-A',
        courtesyTeamIds: [],
        requestedByRole: 'COACH',
        requestedByName: 'Coach',
        afterShot: 12,
        officialName: 'Jury',
        statement: 'Invalid',
      }),
    ).rejects.toThrow('completed Final round');
  });

  it('starts a timeout only after shots 5, 10, 15 and each of shots 16 to 24', async () => {
    const accepted: number[] = [];
    for (let afterShot = 1; afterShot <= 24; afterShot += 1) {
      const service = new MixedTeamTimeoutService(new MemoryRepository(), competitionTypes, mixedTeamFinal, () => now);
      const started = await service
        .start({
          competitionId,
          requestingTeamId: 'USA-A',
          courtesyTeamIds: [],
          requestedByRole: 'COACH',
          requestedByName: 'Coach',
          afterShot,
          officialName: 'Jury',
          statement: 'Timeout',
        })
        .then(
          () => true,
          () => false,
        );
      if (started) accepted.push(afterShot);
    }

    expect(accepted).toEqual([5, 10, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
  });

  it('reads the same round ends from every built-in Mixed Team Final definition', () => {
    const finals = competitionTypes
      .getAll()
      .filter((definition) => definition.teamFormat === 'MIXED_PAIR' && definition.config.name === 'Final');

    expect(finals.map((definition) => definition.id)).toEqual(['ARMIX_FINAL', 'APMIX_FINAL']);
    for (const definition of finals) {
      expect(matchSeriesEndShots(definition)).toEqual([5, 10, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    }
  });

  it('refuses a timeout for a competition MQTT does not know', async () => {
    const service = new MixedTeamTimeoutService(new MemoryRepository(), competitionTypes, {
      competitionTypeOf: async () => null,
    });
    await expect(
      service.start({
        competitionId,
        requestingTeamId: 'USA-A',
        courtesyTeamIds: [],
        requestedByRole: 'COACH',
        requestedByName: 'Coach',
        afterShot: 15,
        officialName: 'Jury',
        statement: 'Timeout',
      }),
    ).rejects.toThrow(`MQTT competition not found: ${competitionId}`);
  });
});
