// SPDX-License-Identifier: MIT
import { ISSF_2026_RULE_PACKS, JRSF_2026_RULE_PACKS, RulePackRegistry } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FinalOperationService } from '@/main/modules/final-operations';
import { SqliteFinalOperationRepository } from '@/main/modules/final-operations/infra/SqliteFinalOperationRepository';
import type { FinalOperationRunDto } from '@/shared/ipc/contracts';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes/CompetitionTypeRegistry';
import { registerBuiltinCompetitionTypes } from '@/shared/competitionTypes/registerBuiltinCompetitionTypes';

import { migratedDatabase } from '../../../../helpers/database';

const COMPETITION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LANE_A = '11111111-1111-4111-8111-111111111111';
const LANE_B = '22222222-2222-4222-8222-222222222222';
const SHOT_A = '33333333-3333-4333-8333-333333333333';
const SHOT_B = '44444444-4444-4444-8444-444444444444';

describe('SqliteFinalOperationRepository', () => {
  let database: Database.Database;
  let repository: SqliteFinalOperationRepository;
  let service: FinalOperationService;

  beforeEach(() => {
    database = migratedDatabase();
    const competitionTypes = new CompetitionTypeRegistry();
    registerBuiltinCompetitionTypes(competitionTypes);
    repository = new SqliteFinalOperationRepository(database);
    service = new FinalOperationService(
      repository,
      competitionTypes,
      new RulePackRegistry([...ISSF_2026_RULE_PACKS, ...JRSF_2026_RULE_PACKS]),
    );
  });

  afterEach(() => database.close());

  /** A BR60S Final run with one closed shoot-off round in which Lane A is the unique lowest. */
  function closedShootOffRun(): FinalOperationRunDto {
    let run = service.create({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S_FINAL',
      scheduledStartAt: '2026-09-11T00:00:00.000Z',
      officialName: 'CRO',
    });
    const completeStep = () => {
      const confirmed = service.confirmStep({ runId: run.id, stepId: run.currentStep!.step.id, officialName: 'CRO' });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Executed',
        officialName: 'CRO',
      });
    };
    while (run.currentStep?.step.effect.type !== 'CHECKPOINT') completeStep();
    run = service.startShootOff({
      runId: run.id,
      checkpointStepId: run.currentStep.step.id,
      eligibleLaneIds: [LANE_A, LANE_B],
      reason: 'Tied',
      officialName: 'Jury',
    });
    while (run.currentStep) completeStep();
    for (const [laneId, shotId, scoreX10] of [
      [LANE_A, SHOT_A, 104],
      [LANE_B, SHOT_B, 105],
    ] as const) {
      service.observeShootOffShot({
        runId: run.id,
        competitionId: COMPETITION_ID,
        iteration: 1,
        laneId,
        shotId,
        scoreX10,
        x: null,
        y: null,
        firedAt: '2026-09-11T00:15:00.000Z',
      });
    }
    return service.closeShootOffRound({ runId: run.id, statement: 'Lane A is lowest', officialName: 'Jury' });
  }

  const storedMetadata = (runId: string, entryType: string) =>
    (
      database
        .prepare('SELECT metadata_json FROM final_operation_entries WHERE run_id = ? AND entry_type = ?')
        .get(runId, entryType) as { metadata_json: string }
    ).metadata_json;

  it('stores the shoot-off metadata the service writes and reads it back unchanged', () => {
    const run = closedShootOffRun();
    const checkpointStepId = run.entries.find((entry) => entry.entryType === 'SHOOT_OFF_STARTED')!.stepId;

    expect(storedMetadata(run.id, 'SHOOT_OFF_STARTED')).toBe(
      JSON.stringify({
        checkpointStepId,
        shotsPerLane: 1,
        units: [
          { unitId: LANE_A, label: LANE_A, laneIds: [LANE_A] },
          { unitId: LANE_B, label: LANE_B, laneIds: [LANE_B] },
        ],
      }),
    );
    const closed = {
      minimumScoreX10: 104,
      eliminatedUnitId: LANE_A,
      eliminatedUnitLabel: LANE_A,
      eliminatedLaneIds: [LANE_A],
      eliminatedLaneId: LANE_A,
      remainingTiedUnitIds: [],
      remainingTiedLaneIds: [],
      unitScores: [
        { unitId: LANE_A, label: LANE_A, laneIds: [LANE_A], scoreX10: 104 },
        { unitId: LANE_B, label: LANE_B, laneIds: [LANE_B], scoreX10: 105 },
      ],
      shotsPerLane: 1,
      shots: [
        { laneId: LANE_A, shotId: SHOT_A, scoreX10: 104, sourceScoreX10: 104 },
        { laneId: LANE_B, shotId: SHOT_B, scoreX10: 105, sourceScoreX10: 105 },
      ],
    };
    expect(storedMetadata(run.id, 'SHOOT_OFF_ROUND_CLOSED')).toBe(JSON.stringify(closed));
    expect(run.entries.at(-1)?.metadata).toEqual(closed);
  });
});
