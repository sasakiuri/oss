import { ISSF_2026_AR60_FINAL } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FinalControlService } from '@/main/modules/final-control';
import { SqliteFinalControlRepository } from '@/main/modules/final-control/infra/SqliteFinalControlRepository';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';
import type { FinalControlLaneSnapshotDto } from '@/shared/ipc/contracts';

import { migratedDatabase } from '../../../../helpers/database';

const COMPETITION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COMMAND_A = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COMMAND_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const lanes: FinalControlLaneSnapshotDto[] = Array.from({ length: 8 }, (_, index) => ({
  laneId: `${index + 1}1111111-1111-4111-8111-111111111111`,
  athleteName: `Athlete ${index + 1}`,
  totalShotCount: 12,
  totalScoreX10: 1000 + index * 10,
  finished: false,
}));

/** The Final checkpoint ledger as SQLite stores and derives it. */
describe('Final control ledger', () => {
  let database: Database.Database;
  let service: FinalControlService;

  beforeEach(() => {
    database = migratedDatabase();
    const registry = new CompetitionTypeRegistry();
    registry.register(competitionTypeFromRulePack(ISSF_2026_AR60_FINAL));
    service = new FinalControlService(new SqliteFinalControlRepository(database), registry);
  });

  afterEach(() => database.close());

  const decide = () =>
    service.recordDecision({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'AR60_FINAL',
      participantCount: 8,
      lanes,
      selectedLaneId: lanes[0]!.laneId,
      resolution: 'CLEAR_LOWEST',
      officialName: 'Jury A',
    });
  const entryRows = (decisionId: string) =>
    database
      .prepare(
        `SELECT entry_type, command_id, command_status, statement, official_name
         FROM final_control_entries WHERE decision_id = ? ORDER BY rowid`,
      )
      .all(decisionId);

  it('keeps every command attempt and completes the decision with the first DONE result', () => {
    const decision = decide();
    expect(decision).toMatchObject({ afterShot: 12, rank: 8, voided: false, commandCompleted: false });

    service.recordCommandResult({
      decisionId: decision.id,
      commandId: COMMAND_A,
      status: 'TIMEOUT',
      statement: 'Lane command ended with timeout',
      officialName: 'CRO A',
    });
    const completed = service.recordCommandResult({
      decisionId: decision.id,
      commandId: COMMAND_B,
      status: 'DONE',
      statement: 'Lane retired as rank 8 after shot 12',
      officialName: 'CRO A',
    });

    expect(completed).toMatchObject({ voided: false, commandCompleted: true });
    expect(completed.commandAttempts.map((attempt) => [attempt.commandId, attempt.status])).toEqual([
      [COMMAND_A, 'TIMEOUT'],
      [COMMAND_B, 'DONE'],
    ]);
    expect(entryRows(decision.id)).toEqual([
      {
        entry_type: 'COMMAND_RESULT',
        command_id: COMMAND_A,
        command_status: 'TIMEOUT',
        statement: 'Lane command ended with timeout',
        official_name: 'CRO A',
      },
      {
        entry_type: 'COMMAND_RESULT',
        command_id: COMMAND_B,
        command_status: 'DONE',
        statement: 'Lane retired as rank 8 after shot 12',
        official_name: 'CRO A',
      },
    ]);
  });

  it('accepts the same command result again but refuses another status for it', () => {
    const decision = decide();
    const result = {
      decisionId: decision.id,
      commandId: COMMAND_A,
      status: 'DONE' as const,
      statement: 'Lane retired as rank 8 after shot 12',
      officialName: 'CRO A',
    };
    service.recordCommandResult(result);

    expect(service.recordCommandResult(result).commandAttempts).toHaveLength(1);
    expect(() => service.recordCommandResult({ ...result, status: 'ERROR' })).toThrow(
      'The command result was already recorded with another status',
    );
  });

  it('voids a decision before its Lane command completed and then refuses command results', () => {
    const decision = decide();
    const voided = service.voidDecision({ decisionId: decision.id, reason: 'Wrong Lane', officialName: 'Jury A' });

    expect(voided).toMatchObject({ voided: true, commandCompleted: false });
    expect(
      service.assess({ competitionId: COMPETITION_ID, competitionTypeId: 'AR60_FINAL', participantCount: 8, lanes }),
    ).toMatchObject({ status: 'READY', expectedRank: 8 });
    expect(() =>
      service.recordCommandResult({
        decisionId: decision.id,
        commandId: COMMAND_A,
        status: 'DONE',
        statement: 'Lane retired as rank 8 after shot 12',
        officialName: 'CRO A',
      }),
    ).toThrow('Cannot append a command result to a voided Final decision');
  });
});
