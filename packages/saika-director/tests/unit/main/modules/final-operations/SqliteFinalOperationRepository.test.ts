// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

import { ISSF_2026_RULE_PACKS, JRSF_2026_RULE_PACKS, RulePackRegistry } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FinalOperationService } from '@/main/modules/final-operations';
import { projectFinalOperation } from '@/main/modules/final-operations/domain/FinalOperationProjector';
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

  afterEach(() => {
    vi.useRealTimers();
    database.close();
  });

  it('validates participant selection in the entire stored script before returning a run', () => {
    const run = service.create({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S_FINAL',
      scheduledStartAt: '2026-09-11T00:00:00.000Z',
      officialName: 'CRO',
    });
    const snapshot = repository.findRunById(run.id)!;
    const step = snapshot.script.shootOff.find(({ effect }) => 'participantSelection' in effect)!;
    Object.assign(step.effect, { participantSelection: 'UNKNOWN' });
    const id = randomUUID();
    const reason = /shootOff\.\d+\.effect\.participantSelection = "UNKNOWN"/;
    expect(() => repository.insertRun({ ...snapshot, id })).toThrow(reason);
    expect(repository.findRunById(id)).toBeNull();

    // Simulate a stored run from another version without editing any existing journal row.
    database
      .prepare(
        'INSERT INTO final_operation_runs (id,competition_id,event_id,competition_type_id,rule_pack_id,script_version,script_snapshot_json,scheduled_start_at,created_by,created_at) ' +
          'SELECT ?,?,event_id,competition_type_id,rule_pack_id,script_version,?,scheduled_start_at,created_by,created_at FROM final_operation_runs WHERE id=?',
      )
      .run(id, id, JSON.stringify(snapshot.script), run.id);
    expect(() => repository.findRunById(id)).toThrow(reason);
    expect(() => repository.findLatestRunByCompetition(id)).toThrow(reason);
    expect(repository.findRunById(run.id)?.id).toBe(run.id);
  });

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

  it('still finds the active run and refuses a duplicate when the venue clock moves back', () => {
    const input = {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S_FINAL',
      scheduledStartAt: '2026-09-11T00:00:00.000Z',
      officialName: 'Recorder',
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse(input.scheduledStartAt);
    vi.setSystemTime(start);
    const previous = service.create(input);
    service.abort({ runId: previous.id, officialName: input.officialName, reason: 'Previous run closed' });
    vi.setSystemTime(start - 1000);
    const active = service.create(input);
    expect(service.getByCompetition(input.competitionId)?.id).toBe(active.id);
    expect(() => service.create(input)).toThrow(/already has an active/);
  });

  it('keeps the confirmation and retries in ledger order across clock corrections', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const scheduledStartAt = '2026-09-11T00:00:00.000Z';
    const start = Date.parse(scheduledStartAt);
    vi.setSystemTime(start);
    const run = service.create({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S_FINAL',
      scheduledStartAt,
      officialName: 'Recorder',
    });
    const common = { runId: run.id, officialName: 'Recorder' };
    const confirmed = service.confirmStep({ ...common, stepId: run.currentStep!.step.id });
    const confirmationEntryId = confirmed.currentStep!.confirmationEntryId!;
    for (const [index, status] of (['ERROR', 'DONE'] as const).entries()) {
      vi.setSystemTime(start - (index + 1) * 1000);
      service.recordExecution({ ...common, confirmationEntryId, status, statement: status });
    }
    const history = repository.findEntriesByRun(run.id);
    expect(history.map((entry) => entry.executionStatus)).toEqual([null, 'ERROR', 'DONE']);
    const read = service.getByCompetition(COMPETITION_ID)!;
    expect(read.entries.map((entry) => entry.id)).toEqual(history.map((entry) => entry.id));
    expect(read.steps[0]!.executionAttempts.map((attempt) => attempt.status)).toEqual(['ERROR', 'DONE']);

    // Make the retry IDs sort opposite to their actual order within one clock tick.
    const sameTick = projectFinalOperation(repository.findRunById(run.id)!, [
      history[0]!,
      { ...history[1]!, recordedAt: scheduledStartAt, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
      { ...history[2]!, recordedAt: scheduledStartAt, id: '00000000-0000-4000-8000-000000000000' },
    ]);
    expect(sameTick.entries.map((entry) => entry.executionStatus)).toEqual([null, 'ERROR', 'DONE']);
  });

  it('reads execution attempts without a command ID and the subsequent abort in ledger order', () => {
    const run = service.create({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S_FINAL',
      scheduledStartAt: '2026-09-11T00:00:00.000Z',
      officialName: 'CRO',
    });
    const common = { runId: run.id, officialName: 'CRO' };
    const stepId = run.currentStep!.step.id;
    const confirmed = service.confirmStep({ ...common, stepId });
    const confirmationEntryId = confirmed.currentStep!.confirmationEntryId!;
    for (const status of ['ERROR', 'DONE'] as const) {
      service.recordExecution({ ...common, confirmationEntryId, status, statement: status });
    }
    service.abort({ ...common, reason: 'Final stopped' });
    expect(repository.findEntriesByRun(run.id)).toMatchObject([
      {
        entryType: 'STEP_CONFIRMED',
        stepId,
        id: confirmationEntryId,
        executionStatus: null,
        confirmationEntryId: null,
      },
      { entryType: 'EXECUTION_RESULT', stepId, confirmationEntryId, executionStatus: 'ERROR', commandId: null },
      { entryType: 'EXECUTION_RESULT', stepId, confirmationEntryId, executionStatus: 'DONE', commandId: null },
      { entryType: 'ABORTED', stepId: null, stepSnapshot: null, confirmationEntryId: null, executionStatus: null },
    ]);
  });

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

  /** A run of its own with one stored shoot-off entry of the given metadata, written as an older version did. */
  function storedEntry(entryType: 'SHOOT_OFF_STARTED' | 'SHOOT_OFF_ROUND_CLOSED', metadata: unknown) {
    const run = service.create({
      competitionId: randomUUID(),
      competitionTypeId: 'BR60S_FINAL',
      scheduledStartAt: '2026-09-11T00:00:00.000Z',
      officialName: 'CRO',
    });
    database
      .prepare(
        `INSERT INTO final_operation_entries (
           id, run_id, entry_type, branch, iteration, step_id, step_snapshot_json, eligible_lane_ids_json,
           statement, official_name, recorded_at, metadata_json
         ) VALUES (?, ?, ?, 'SHOOT_OFF', 1, 'checkpoint', '{}', ?, 'Recorded earlier', 'Jury', ?, ?)`,
      )
      .run(
        randomUUID(),
        run.id,
        entryType,
        JSON.stringify([LANE_A, LANE_B]),
        '2026-09-11T00:10:00.000Z',
        metadata === null ? null : JSON.stringify(metadata),
      );
    return () => repository.findEntriesByRun(run.id).find((entry) => entry.entryType === entryType)?.metadata;
  }

  it('reads an outcome recorded before scoring units existed with its Lanes as units', () => {
    const metadata = storedEntry('SHOOT_OFF_ROUND_CLOSED', {
      eliminatedLaneId: LANE_A,
      remainingTiedLaneIds: [LANE_B, 7],
      unitScores: 'none',
    });

    expect(metadata()).toEqual({
      eliminatedUnitId: LANE_A,
      eliminatedUnitLabel: null,
      eliminatedLaneIds: [LANE_A],
      eliminatedLaneId: LANE_A,
      remainingTiedUnitIds: [LANE_B],
      remainingTiedLaneIds: [LANE_B],
      unitScores: [],
    });
    expect(storedEntry('SHOOT_OFF_ROUND_CLOSED', null)()).toBeNull();
  });

  it('leaves out malformed outcome fields and unit scores', () => {
    const metadata = storedEntry('SHOOT_OFF_ROUND_CLOSED', {
      eliminatedUnitId: 42,
      remainingTiedUnitIds: [LANE_A, 7],
      unitScores: [
        'Score A',
        null,
        [LANE_A],
        { unitId: LANE_A, label: 'Empty Lanes', laneIds: [], scoreX10: 99 },
        { unitId: LANE_A, label: 'Text score', laneIds: [LANE_A], scoreX10: '99' },
        { unitId: LANE_A, label: 7, laneIds: [LANE_A], scoreX10: 99 },
        { unitId: LANE_B, label: 'Valid', laneIds: [LANE_B, 3], scoreX10: 98 },
      ],
      shotsPerLane: 0,
      shots: [{ laneId: LANE_A, shotId: SHOT_A, scoreX10: 104 }, { laneId: LANE_B }],
    });

    expect(metadata()).toEqual({
      eliminatedUnitId: null,
      eliminatedUnitLabel: null,
      eliminatedLaneIds: [],
      eliminatedLaneId: null,
      remainingTiedUnitIds: [LANE_A],
      remainingTiedLaneIds: [],
      unitScores: [{ unitId: LANE_B, label: 'Valid', laneIds: [LANE_B], scoreX10: 98 }],
      shots: [{ laneId: LANE_A, shotId: SHOT_A, scoreX10: 104 }],
    });
  });

  it('reads a shoot-off start without a snapshot and refuses a malformed one', () => {
    expect(storedEntry('SHOOT_OFF_STARTED', null)()).toBeNull();
    expect(storedEntry('SHOOT_OFF_STARTED', { checkpointStepId: 'checkpoint' })()).toEqual({
      checkpointStepId: 'checkpoint',
    });
    expect(storedEntry('SHOOT_OFF_STARTED', { shotsPerLane: 0 })).toThrow('Stored shoot-off shot count is invalid');
    expect(storedEntry('SHOOT_OFF_STARTED', { units: 'all' })).toThrow('Stored shoot-off scoring units are invalid');
    expect(storedEntry('SHOOT_OFF_STARTED', { units: [{ unitId: LANE_A, label: 'A', laneIds: [1] }] })).toThrow(
      'Stored shoot-off scoring unit is invalid',
    );
  });

  it('projects a round started without a snapshot from its eligible Lanes and the script', () => {
    storedEntry('SHOOT_OFF_STARTED', null);
    const run = service.getByCompetition(
      (
        database.prepare('SELECT competition_id FROM final_operation_runs ORDER BY rowid DESC').get() as {
          competition_id: string;
        }
      ).competition_id,
    );

    expect(run?.shootOff).toMatchObject({
      shotsPerLane: 1,
      units: [
        { unitId: LANE_A, label: LANE_A, laneIds: [LANE_A] },
        { unitId: LANE_B, label: LANE_B, laneIds: [LANE_B] },
      ],
    });
  });
});
