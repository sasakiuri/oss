import { ISSF_2026_ARMIX_FINAL } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IFinalistRetirementTransport } from '@/main/modules/final-control';

import { MixedTeamFinalControlService } from '@/main/modules/mixed-team-final-control/application/MixedTeamFinalControlService';
import { SqliteMixedTeamFinalControlRepository } from '@/main/modules/mixed-team-final-control/infra/SqliteMixedTeamFinalControlRepository';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';
import type { MixedTeamFinalSnapshotDto } from '@/shared/ipc/contracts';

import { migratedDatabase } from '../../../../helpers/database';

const COMPETITION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMMAND_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COMMAND_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const COMMAND_C = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function teams(shotCount: number, totals = [1800, 1820, 1840, 1860]): MixedTeamFinalSnapshotDto[] {
  return totals.map((total, teamIndex) => ({
    teamId: `team-${teamIndex + 1}`,
    teamName: `Team ${teamIndex + 1}`,
    nationCode: ['USA', 'JPN', 'GER', 'FRA'][teamIndex]!,
    members: (['F', 'M'] as const).map((gender, memberIndex) => ({
      laneId: `${teamIndex + 1}${memberIndex + 1}111111-1111-4111-8111-111111111111`,
      participantId: `participant-${teamIndex}-${memberIndex}`,
      athleteName: `Athlete ${teamIndex}-${memberIndex}`,
      gender,
      totalShotCount: shotCount,
      totalScoreX10: Math.floor(total / 2) + memberIndex,
      finished: false,
    })),
  }));
}

const FEMALE = '11111111-1111-4111-8111-111111111111';
const MALE = '12111111-1111-4111-8111-111111111111';

describe('MixedTeamFinalControlService', () => {
  let database: Database.Database;
  let repository: SqliteMixedTeamFinalControlRepository;
  let service: MixedTeamFinalControlService;
  let retire: ReturnType<typeof vi.fn<IFinalistRetirementTransport['retire']>>;

  beforeEach(() => {
    database = migratedDatabase();
    repository = new SqliteMixedTeamFinalControlRepository(database);
    const registry = new CompetitionTypeRegistry();
    registry.register(competitionTypeFromRulePack(ISSF_2026_ARMIX_FINAL));
    retire = vi.fn<IFinalistRetirementTransport['retire']>();
    service = new MixedTeamFinalControlService(repository, registry, { retire });
  });

  afterEach(() => database.close());

  const decide = () =>
    service.recordDecision({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'ARMIX_FINAL',
      teams: teams(18),
      selectedTeamId: 'team-1',
      resolution: 'CLEAR_LOWEST',
      officialName: 'Jury A',
    });

  it.each(['laneId', 'participantId'] as const)('never records a retirement against a shared %s', (key) => {
    const snapshots = teams(18);
    snapshots[3]!.members[0]![key] = snapshots[0]!.members[0]![key];
    expect(() =>
      service.recordDecision({
        competitionId: COMPETITION_ID,
        competitionTypeId: 'ARMIX_FINAL',
        teams: snapshots,
        selectedTeamId: 'team-1',
        resolution: 'CLEAR_LOWEST',
        officialName: 'Jury A',
      }),
    ).toThrow(/unique/i);
    expect(repository.findByCompetition(COMPETITION_ID)).toEqual([]);
  });

  it('records the lowest team with both member Lanes and the current rule reference', () => {
    expect(decide()).toMatchObject({
      afterShot: 18,
      rank: 4,
      selectedTeamId: 'team-1',
      memberLaneIds: [FEMALE, MALE],
      ruleReference: 'ISSF 6.18.3, 6.18.3.6',
      voided: false,
      commandCompleted: false,
      latestLaneStatuses: {},
      commandAttempts: [],
    });
  });

  it('completes the decision when the latest result of every member Lane is DONE', () => {
    const decision = decide();
    const partial = service.recordCommandBatch({
      decisionId: decision.id,
      laneResults: [
        { laneId: FEMALE, commandId: COMMAND_A, status: 'DONE', error: null },
        { laneId: MALE, commandId: COMMAND_B, status: 'TIMEOUT', error: null },
      ],
      statement: 'Retirement command for team-1: 11111111=DONE, 12111111=TIMEOUT',
      officialName: 'CRO A',
    });
    expect(partial).toMatchObject({
      commandCompleted: false,
      latestLaneStatuses: { [FEMALE]: 'DONE', [MALE]: 'TIMEOUT' },
    });

    const completed = service.recordCommandBatch({
      decisionId: decision.id,
      laneResults: [{ laneId: MALE, commandId: COMMAND_C, status: 'DONE', error: null }],
      statement: 'Retirement command for team-1: 12111111=DONE',
      officialName: 'CRO A',
    });
    expect(completed).toMatchObject({
      commandCompleted: true,
      latestLaneStatuses: { [FEMALE]: 'DONE', [MALE]: 'DONE' },
    });
    expect(
      database
        .prepare(
          `SELECT entry_type, command_results_json, statement, official_name
           FROM mixed_team_final_entries WHERE decision_id = ? ORDER BY rowid`,
        )
        .all(decision.id),
    ).toEqual([
      {
        entry_type: 'COMMAND_BATCH',
        command_results_json: JSON.stringify([
          { laneId: FEMALE, commandId: COMMAND_A, status: 'DONE', error: null },
          { laneId: MALE, commandId: COMMAND_B, status: 'TIMEOUT', error: null },
        ]),
        statement: 'Retirement command for team-1: 11111111=DONE, 12111111=TIMEOUT',
        official_name: 'CRO A',
      },
      {
        entry_type: 'COMMAND_BATCH',
        command_results_json: JSON.stringify([{ laneId: MALE, commandId: COMMAND_C, status: 'DONE', error: null }]),
        statement: 'Retirement command for team-1: 12111111=DONE',
        official_name: 'CRO A',
      },
    ]);
  });

  it('retires both member Lanes, records their answers and retries only the member that did not acknowledge', async () => {
    const decision = decide();
    retire.mockImplementation(async ({ laneId }) =>
      laneId === FEMALE
        ? { commandId: COMMAND_A, lanes: [{ laneId, status: 'done' }] }
        : { commandId: COMMAND_B, lanes: [{ laneId, status: 'timeout' }] },
    );

    await expect(service.retire({ decisionId: decision.id, officialName: 'CRO A' })).rejects.toThrow(
      'Mixed Team retirement was only partially completed; retry the pending member Lane(s)',
    );
    retire.mockImplementation(async ({ laneId }) => ({ commandId: COMMAND_C, lanes: [{ laneId, status: 'done' }] }));
    const completed = await service.retire({ decisionId: decision.id, officialName: 'CRO A' });

    expect(retire.mock.calls.map(([input]) => input.laneId)).toEqual([FEMALE, MALE, MALE]);
    expect(retire).toHaveBeenCalledWith({
      competitionId: COMPETITION_ID,
      laneId: FEMALE,
      checkpointId: decision.id,
      rank: 4,
      afterShot: 18,
    });
    expect(completed).toMatchObject({ commandCompleted: true });
    expect(
      database
        .prepare(
          'SELECT command_results_json, statement FROM mixed_team_final_entries WHERE decision_id = ? ORDER BY rowid',
        )
        .all(decision.id),
    ).toEqual([
      {
        command_results_json: JSON.stringify([
          { laneId: FEMALE, commandId: COMMAND_A, status: 'DONE', error: null },
          { laneId: MALE, commandId: COMMAND_B, status: 'TIMEOUT', error: null },
        ]),
        statement: 'Retirement command for team-1: 11111111=DONE, 12111111=TIMEOUT',
      },
      {
        command_results_json: JSON.stringify([{ laneId: MALE, commandId: COMMAND_C, status: 'DONE', error: null }]),
        statement: 'Retirement command for team-1: 12111111=DONE',
      },
    ]);
  });

  it('records the members that answered when another member command cannot be sent', async () => {
    const decision = decide();
    retire.mockImplementation(async ({ laneId }) => {
      if (laneId === MALE) throw new Error('Lane is not connected');
      return { commandId: COMMAND_A, lanes: [{ laneId, status: 'error', error: { code: 'X', message: 'Busy' } }] };
    });

    await expect(service.retire({ decisionId: decision.id, officialName: 'CRO A' })).rejects.toThrow(
      'Mixed Team retirement was only partially completed; retry the pending member Lane(s)',
    );
    expect(service.list(COMPETITION_ID)[0]!.commandAttempts.map((attempt) => attempt.laneResults)).toEqual([
      [{ laneId: FEMALE, commandId: COMMAND_A, status: 'ERROR', error: 'Busy' }],
    ]);
  });

  it('retires each member once when the retirement is requested twice at once', async () => {
    const decision = decide();
    retire.mockImplementation(async ({ laneId }) => ({ commandId: COMMAND_A, lanes: [{ laneId, status: 'done' }] }));

    await Promise.all([
      service.retire({ decisionId: decision.id, officialName: 'CRO A' }),
      service.retire({ decisionId: decision.id, officialName: 'CRO A' }),
    ]);

    expect(retire.mock.calls.map(([input]) => input.laneId)).toEqual([FEMALE, MALE]);
    expect(service.list(COMPETITION_ID)[0]!.commandAttempts).toHaveLength(1);
  });

  it('commands no member Lane of a voided decision', async () => {
    const decision = decide();
    repository.appendEntry({
      id: crypto.randomUUID(),
      decisionId: decision.id,
      entryType: 'VOID',
      commandResults: null,
      statement: 'Recorded in error',
      officialName: 'Jury A',
      recordedAt: '2026-08-31T01:00:00.000Z',
    });

    await expect(service.retire({ decisionId: decision.id, officialName: 'CRO A' })).rejects.toThrow(
      'Cannot append Lane results to a voided team decision',
    );
    expect(retire).not.toHaveBeenCalled();
  });

  it('refuses Lane results of another team and of a voided decision', () => {
    const decision = decide();
    expect(() =>
      service.recordCommandBatch({
        decisionId: decision.id,
        laneResults: [
          { laneId: '21111111-1111-4111-8111-111111111111', commandId: COMMAND_A, status: 'DONE', error: null },
        ],
        statement: 'Wrong team',
        officialName: 'CRO A',
      }),
    ).toThrow('Command results must identify unique members of the selected team');

    repository.appendEntry({
      id: crypto.randomUUID(),
      decisionId: decision.id,
      entryType: 'VOID',
      commandResults: null,
      statement: 'Recorded in error',
      officialName: 'Jury A',
      recordedAt: '2026-08-31T01:00:00.000Z',
    });
    expect(service.list(COMPETITION_ID)[0]).toMatchObject({ voided: true, commandCompleted: false });
    expect(() =>
      service.recordCommandBatch({
        decisionId: decision.id,
        laneResults: [{ laneId: FEMALE, commandId: COMMAND_A, status: 'DONE', error: null }],
        statement: 'Retirement command for team-1: 11111111=DONE',
        officialName: 'CRO A',
      }),
    ).toThrow('Cannot append Lane results to a voided team decision');
  });
});
