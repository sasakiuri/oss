import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RangeInterruptionService } from '@/main/modules/range-interruptions/application/RangeInterruptionService';
import { SqliteQualificationRecoveryExecutionRepository } from '@/main/modules/range-interruptions/infra/SqliteQualificationRecoveryExecutionRepository';
import { SqliteQualificationRecoverySettlementRepository } from '@/main/modules/range-interruptions/infra/SqliteQualificationRecoverySettlementRepository';
import { SqliteRangeInterruptionRepository } from '@/main/modules/range-interruptions/infra/SqliteRangeInterruptionRepository';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes';

import { migratedDatabase } from '../../../../helpers/database';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const LANE_A = '44444444-4444-4444-8444-444444444444';
const LANE_B = '55555555-5555-4555-8555-555555555555';
const COMMAND_A = '66666666-6666-4666-8666-666666666666';
const COMMAND_B = '77777777-7777-4777-8777-777777777777';

/** The rows the range interruption ledger keeps for applied Lane commands. */
describe('range interruption Lane command ledger', () => {
  let database: Database.Database;
  let service: RangeInterruptionService;

  beforeEach(() => {
    database = migratedDatabase();
    service = new RangeInterruptionService(
      new SqliteRangeInterruptionRepository(database),
      new CompetitionTypeRegistry(),
      new SqliteQualificationRecoveryExecutionRepository(database),
      new SqliteQualificationRecoverySettlementRepository(database),
    );
  });

  afterEach(() => database.close());

  const open = (laneId?: string) =>
    service.create({
      scopes: [{ scopeType: 'COMPETITION', scopeId: COMPETITION_ID }],
      cause: 'ALL_TARGET_FAILURE',
      phase: 'MATCH',
      startedAt: '2026-08-31T01:00:00.000Z',
      remainingSecondsAtStart: 240,
      ...(laneId ? { laneId } : {}),
      summary: 'Range target failure',
      details: 'Every target stopped scoring.',
      openedBy: 'Range Officer A',
    });

  const batchRows = (caseId: string) =>
    database
      .prepare(
        `SELECT competition_id, operation, target_lane_ids_json, success, results_json, official_name, occurred_at
         FROM range_interruption_command_batches WHERE case_id = ? ORDER BY rowid`,
      )
      .all(caseId);
  const entryRows = (caseId: string) =>
    database
      .prepare(
        `SELECT entry_type AS type, occurred_at, statement, official_name, rule_reference, command_id
         FROM range_interruption_entries WHERE case_id = ? ORDER BY rowid`,
      )
      .all(caseId);

  it('keeps every Lane outcome of a range batch and records the transition once every target Lane is done', async () => {
    const opened = await open();
    const batch = (
      commandId: string,
      lanes: Parameters<typeof service.recordCommandBatch>[0]['commands'][0]['lanes'],
    ) =>
      service.recordCommandBatch({
        caseId: opened.id,
        competitionId: COMPETITION_ID,
        operation: 'PAUSE',
        targetLaneIds: [LANE_A, LANE_B],
        officialName: 'Officer A',
        occurredAt: '2026-08-31T01:00:05.000Z',
        commands: [{ commandId, action: 'pause-timer', lanes }],
      });

    await batch(COMMAND_A, [
      { laneId: LANE_A, status: 'done', acknowledgedAt: '2026-08-31T01:00:02.000Z' },
      { laneId: LANE_B, status: 'timeout', error: { code: 'TIMEOUT', message: 'No acknowledgement' } },
    ]);
    expect(entryRows(opened.id)).toEqual([]);

    const recorded = await batch(COMMAND_B, [
      { laneId: LANE_B, status: 'done', acknowledgedAt: '2026-08-31T01:00:04.000Z' },
    ]);

    expect(batchRows(opened.id)).toEqual([
      {
        competition_id: COMPETITION_ID,
        operation: 'PAUSE',
        target_lane_ids_json: JSON.stringify([LANE_A, LANE_B]),
        success: 0,
        results_json: JSON.stringify([
          {
            commandId: COMMAND_A,
            action: 'pause-timer',
            laneId: LANE_A,
            status: 'done',
            errorCode: null,
            errorMessage: null,
            acknowledgedAt: '2026-08-31T01:00:02.000Z',
          },
          {
            commandId: COMMAND_A,
            action: 'pause-timer',
            laneId: LANE_B,
            status: 'timeout',
            errorCode: 'TIMEOUT',
            errorMessage: 'No acknowledgement',
            acknowledgedAt: null,
          },
        ]),
        official_name: 'Officer A',
        occurred_at: '2026-08-31T01:00:05.000Z',
      },
      {
        competition_id: COMPETITION_ID,
        operation: 'PAUSE',
        target_lane_ids_json: JSON.stringify([LANE_A, LANE_B]),
        success: 1,
        results_json: JSON.stringify([
          {
            commandId: COMMAND_B,
            action: 'pause-timer',
            laneId: LANE_B,
            status: 'done',
            errorCode: null,
            errorMessage: null,
            acknowledgedAt: '2026-08-31T01:00:04.000Z',
          },
        ]),
        official_name: 'Officer A',
        occurred_at: '2026-08-31T01:00:05.000Z',
      },
    ]);
    const completedBatch = recorded.commandBatches.at(-1)!;
    expect(entryRows(opened.id)).toEqual([
      {
        type: 'PAUSE_APPLIED',
        occurred_at: '2026-08-31T01:00:05.000Z',
        statement: `Range STOP acknowledged by all 2 intended Lane(s); per-Lane outcomes are retained in batch ${completedBatch.id}.`,
        official_name: 'Officer A',
        rule_reference: 'ISSF 6.10.9 / 6.11.3',
        command_id: completedBatch.id,
      },
    ]);
  });

  it('records an acknowledged Lane STOP as an applied Lane command entry', async () => {
    const opened = await open(LANE_A);

    await service.appendEntry({
      caseId: opened.id,
      type: 'PAUSE_APPLIED',
      occurredAt: '2026-08-31T01:00:01.000Z',
      statement: 'Lane STOP acknowledged; timer captured at 3:58 remaining of 10:00.',
      officialName: 'Officer A',
      ruleReference: 'ISSF 6.10.9 / 6.11.3',
      commandId: COMMAND_A,
    });

    expect(entryRows(opened.id)).toEqual([
      {
        type: 'PAUSE_APPLIED',
        occurred_at: '2026-08-31T01:00:01.000Z',
        statement: 'Lane STOP acknowledged; timer captured at 3:58 remaining of 10:00.',
        official_name: 'Officer A',
        rule_reference: 'ISSF 6.10.9 / 6.11.3',
        command_id: COMMAND_A,
      },
    ]);
  });
});
