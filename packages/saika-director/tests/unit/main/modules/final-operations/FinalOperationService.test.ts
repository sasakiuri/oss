import {
  ISSF_2026_ARMIX_FINAL,
  ISSF_2026_AR60_FINAL,
  ISSF_2026_P25_FINAL,
  ISSF_2026_RFPM_FINAL,
  RulePackRegistry,
} from '@sasakiuri/saika-rules';
import { describe, expect, it, vi } from 'vitest';

import { LiveFinalOperationService } from '@/main/modules/final-operations/application/LiveFinalOperationService';
import {
  FinalOperationService,
  type FinalOperationEntry,
  type FinalOperationRun,
  type FinalOperationShootOffShot,
  type IFinalOperationRepository,
} from '@/main/modules/final-operations';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';

const competitionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const commandId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const laneA = '11111111-1111-4111-8111-111111111111';
const laneB = '22222222-2222-4222-8222-222222222222';
const laneC = '33333333-3333-4333-8333-333333333333';
const laneD = '44444444-4444-4444-8444-444444444444';

class MemoryRepository implements IFinalOperationRepository {
  readonly runs: FinalOperationRun[] = [];
  readonly entries: FinalOperationEntry[] = [];
  readonly shootOffShots: FinalOperationShootOffShot[] = [];

  insertRun(run: FinalOperationRun): void {
    this.runs.push(run);
  }

  appendEntry(entry: FinalOperationEntry): void {
    this.entries.push(entry);
  }

  findRunById(id: string): FinalOperationRun | null {
    return this.runs.find((run) => run.id === id) ?? null;
  }

  findLatestRunByCompetition(targetCompetitionId: string): FinalOperationRun | null {
    return [...this.runs].reverse().find((run) => run.competitionId === targetCompetitionId) ?? null;
  }

  findEntriesByRun(runId: string): FinalOperationEntry[] {
    return this.entries.filter((entry) => entry.runId === runId);
  }

  appendShootOffShot(shot: FinalOperationShootOffShot): void {
    if (this.shootOffShots.some((entry) => entry.shotId === shot.shotId)) return;
    this.shootOffShots.push(shot);
  }

  findShootOffShotsByRun(runId: string): FinalOperationShootOffShot[] {
    return this.shootOffShots.filter((shot) => shot.runId === runId);
  }
}

function createService() {
  const competitionTypes = new CompetitionTypeRegistry();
  competitionTypes.register(competitionTypeFromRulePack(ISSF_2026_AR60_FINAL));
  const repository = new MemoryRepository();
  return {
    service: new FinalOperationService(repository, competitionTypes, new RulePackRegistry([ISSF_2026_AR60_FINAL])),
    repository,
  };
}

function createMixedTeamService() {
  const competitionTypes = new CompetitionTypeRegistry();
  competitionTypes.register(competitionTypeFromRulePack(ISSF_2026_ARMIX_FINAL));
  const repository = new MemoryRepository();
  return {
    service: new FinalOperationService(repository, competitionTypes, new RulePackRegistry([ISSF_2026_ARMIX_FINAL])),
    repository,
  };
}

function create25mService(pack: typeof ISSF_2026_P25_FINAL | typeof ISSF_2026_RFPM_FINAL) {
  const competitionTypes = new CompetitionTypeRegistry();
  competitionTypes.register(competitionTypeFromRulePack(pack));
  const repository = new MemoryRepository();
  return {
    service: new FinalOperationService(repository, competitionTypes, new RulePackRegistry([pack])),
    repository,
  };
}

describe('FinalOperationService', () => {
  it('persists the exact officially selected firing group for a Rapid Fire Final step', () => {
    const { service } = create25mService(ISSF_2026_RFPM_FINAL);
    let run = service.create({
      competitionId,
      competitionTypeId: 'RFPM_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    while (
      run.currentStep?.step.effect.type !== 'RUN_TIMED_TARGET' ||
      run.currentStep.step.effect.participantSelection !== 'OFFICIAL_SELECTED'
    ) {
      const confirmed = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }

    expect(() =>
      service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        eligibleLaneIds: [laneA],
        officialName: 'CRO A',
      }),
    ).toThrow('requires exactly 2');

    const confirmed = service.confirmStep({
      runId: run.id,
      stepId: run.currentStep.step.id,
      eligibleLaneIds: [laneA, laneB],
      officialName: 'CRO A',
    });
    expect(confirmed.currentStep?.eligibleLaneIds).toEqual([laneA, laneB]);

    run = service.recordExecution({
      runId: run.id,
      confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
      status: 'DONE',
      statement: 'First group completed',
      officialName: 'CRO A',
    });
    while (
      run.currentStep?.step.effect.type !== 'RUN_TIMED_TARGET' ||
      run.currentStep.step.effect.participantSelection !== 'OFFICIAL_SELECTED'
    ) {
      const nextConfirmation = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: nextConfirmation.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }

    expect(() =>
      service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        eligibleLaneIds: [laneA, laneC],
        officialName: 'CRO A',
      }),
    ).toThrow('already fired in this series group');
    expect(() =>
      service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        eligibleLaneIds: [laneC, laneD],
        officialName: 'CRO A',
      }),
    ).not.toThrow();
  });

  it('keeps a confirmed step pending until its execution succeeds', () => {
    const { service } = createService();
    const run = service.create({
      competitionId,
      competitionTypeId: 'AR60_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    expect(run.currentStep?.step.id).toContain('reporting');
    expect(run.currentStep?.scheduledFor).toBe('2026-09-02T02:30:00.000Z');
    expect(() =>
      service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        eligibleLaneIds: [laneA, laneB],
        officialName: 'CRO A',
      }),
    ).toThrow('cannot be restricted');

    const confirmed = service.confirmStep({
      runId: run.id,
      stepId: run.currentStep!.step.id,
      officialName: 'CRO A',
    });
    expect(confirmed.currentStep?.status).toBe('AWAITING_EXECUTION');
    const confirmationEntryId = confirmed.currentStep!.confirmationEntryId!;
    expect(service.requireExecutableStep(run.id, confirmationEntryId)).toEqual({
      competitionId,
      eventId: null,
      branch: 'MAIN',
      iteration: 0,
      step: confirmed.currentStep!.step,
      eligibleLaneIds: [],
      confirmedBy: 'CRO A',
    });
    expect(() => service.requireExecutableStep(run.id, '99999999-9999-4999-8999-999999999999')).toThrow(
      'is not the current executable Final step',
    );

    const failed = service.recordExecution({
      runId: run.id,
      confirmationEntryId,
      status: 'ERROR',
      commandId,
      statement: 'Lane cue publish failed',
      officialName: 'CRO A',
    });
    expect(failed.currentStep?.status).toBe('AWAITING_EXECUTION');

    const completed = service.recordExecution({
      runId: run.id,
      confirmationEntryId,
      status: 'DONE',
      commandId,
      statement: 'Lane cue published',
      officialName: 'CRO A',
    });
    expect(completed.currentStep?.step.id).toContain('athletes-to-line');
  });

  it('allows a reasoned check skip but never skips an operational command', () => {
    const { service } = createService();
    const run = service.create({
      competitionId,
      competitionTypeId: 'AR60_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    const afterSkip = service.skipStep({
      runId: run.id,
      stepId: run.currentStep!.step.id,
      reason: 'Reporting was recorded by the preparation-area checklist.',
      officialName: 'CRO A',
    });
    expect(afterSkip.currentStep?.step.id).toContain('athletes-to-line');
    expect(() =>
      service.skipStep({
        runId: run.id,
        stepId: afterSkip.currentStep!.step.id,
        reason: 'Do not skip commands.',
        officialName: 'CRO A',
      }),
    ).toThrow('cannot be skipped');
  });

  it('starts a shoot-off only at the checkpoint awaiting confirmation on the main branch', () => {
    const { service } = createService();
    let run = service.create({
      competitionId,
      competitionTypeId: 'AR60_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    const start = (checkpointStepId: string) =>
      service.startShootOff({
        runId: run.id,
        checkpointStepId,
        eligibleLaneIds: [laneA, laneB],
        reason: 'Lowest totals are tied.',
        officialName: 'Jury A',
      });
    expect(() => start(run.currentStep!.step.id)).toThrow(
      `Checkpoint ${run.currentStep!.step.id} is not ready for a shoot-off`,
    );
    while (run.currentStep?.step.effect.type !== 'CHECKPOINT') {
      const confirmed = service.confirmStep({ runId: run.id, stepId: run.currentStep!.step.id, officialName: 'CRO A' });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }
    expect(() => start('another-step')).toThrow('Checkpoint another-step is not ready for a shoot-off');
    expect(start(run.currentStep.step.id).currentBranch).toBe('SHOOT_OFF');
  });

  it('runs a repeatable shoot-off branch at a checkpoint and closes it from observed shots', () => {
    const { service } = createService();
    let run = service.create({
      competitionId,
      competitionTypeId: 'AR60_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    while (run.currentStep?.step.effect.type !== 'CHECKPOINT') {
      const confirmed = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }

    run = service.startShootOff({
      runId: run.id,
      checkpointStepId: run.currentStep.step.id,
      eligibleLaneIds: [laneA, laneB],
      reason: 'Lowest totals are tied.',
      officialName: 'Jury A',
    });
    expect(run.currentBranch).toBe('SHOOT_OFF');
    expect(run.shootOff).toMatchObject({ iteration: 1, status: 'ACTIVE', eligibleLaneIds: [laneA, laneB] });
    expect(() =>
      service.observeShootOffShot({
        runId: run.id,
        competitionId,
        iteration: 1,
        laneId: laneA,
        shotId: '99999999-9999-4999-8999-999999999997',
        scoreX10: 101,
        x: null,
        y: null,
        firedAt: '2026-09-02T03:09:58.000Z',
      }),
    ).toThrow('has not opened its firing window');

    while (run.currentStep) {
      const confirmed = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }
    expect(run.shootOff?.status).toBe('AWAITING_RESOLUTION');

    expect(() =>
      service.observeShootOffShot({
        runId: run.id,
        competitionId: '99999999-9999-4999-8999-999999999999',
        iteration: 1,
        laneId: laneA,
        shotId: '99999999-9999-4999-8999-999999999998',
        scoreX10: 101,
        x: null,
        y: null,
        firedAt: '2026-09-02T03:09:59.000Z',
      }),
    ).toThrow('competition does not match');

    run = service.observeShootOffShot({
      runId: run.id,
      competitionId,
      iteration: 1,
      laneId: laneA,
      shotId: '33333333-3333-4333-8333-333333333333',
      scoreX10: 101,
      x: 1,
      y: 2,
      firedAt: '2026-09-02T03:10:00.000Z',
    });
    expect(() =>
      service.closeShootOffRound({ runId: run.id, statement: 'Premature close', officialName: 'Jury A' }),
    ).toThrow(`Shoot-off requires 1 shot(s) per Lane; incomplete Lane(s): ${laneB}`);
    expect(service.getByCompetition(competitionId)?.shootOff?.status).toBe('AWAITING_RESOLUTION');
    run = service.observeShootOffShot({
      runId: run.id,
      competitionId,
      iteration: 1,
      laneId: laneB,
      shotId: '44444444-4444-4444-8444-444444444444',
      scoreX10: 98,
      x: 3,
      y: 4,
      firedAt: '2026-09-02T03:10:01.000Z',
    });
    expect(run.shootOff?.shots).toHaveLength(2);

    run = service.closeShootOffRound({
      runId: run.id,
      statement: 'Lane B is the unique lowest score.',
      officialName: 'Jury A',
    });
    expect(run.currentBranch).toBe('MAIN');
    expect(run.currentStep?.step.effect.type).toBe('CHECKPOINT');
    expect(run.entries.find((entry) => entry.entryType === 'SHOOT_OFF_ROUND_CLOSED')?.metadata).toMatchObject({
      eliminatedLaneId: laneB,
      remainingTiedLaneIds: [],
    });

    const replayed = service.observeShootOffShot({
      runId: run.id,
      competitionId,
      iteration: 1,
      laneId: laneB,
      shotId: '44444444-4444-4444-8444-444444444444',
      scoreX10: 98,
      x: 3,
      y: 4,
      firedAt: '2026-09-02T03:10:01.000Z',
    });
    expect(replayed.currentBranch).toBe('MAIN');
    expect(replayed.shootOffShots).toHaveLength(2);
  });

  it('scores a Mixed Team shoot-off by immutable two-Lane team units', ({ onTestFinished }) => {
    // Entries recorded in the same millisecond are ordered by ID, independently of append order.
    vi.useFakeTimers({ toFake: ['Date'] });
    let sequence = 1000;
    const ids = vi
      .spyOn(crypto, 'randomUUID')
      .mockImplementation(() => `00000000-0000-4000-8000-${String(sequence--).padStart(12, '0')}`);
    onTestFinished(() => {
      ids.mockRestore();
      vi.useRealTimers();
    });
    const { service } = createMixedTeamService();
    let run = service.create({
      competitionId,
      competitionTypeId: 'ARMIX_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    while (run.currentStep?.step.effect.type !== 'CHECKPOINT') {
      const confirmed = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }

    expect(() =>
      service.startShootOff({
        runId: run.id,
        checkpointStepId: run.currentStep!.step.id,
        eligibleLaneIds: [laneA, laneB, laneC, laneD],
        reason: 'Two teams are tied.',
        officialName: 'Jury A',
      }),
    ).toThrow('requires explicit two-Lane scoring units');

    run = service.startShootOff({
      runId: run.id,
      checkpointStepId: run.currentStep.step.id,
      eligibleLaneIds: [laneA, laneB, laneC, laneD],
      units: [
        { unitId: 'TEAM-A', label: 'Team Alpha', laneIds: [laneA, laneB] },
        { unitId: 'TEAM-B', label: 'Team Bravo', laneIds: [laneC, laneD] },
      ],
      reason: 'Two teams are tied.',
      officialName: 'Jury A',
    });
    expect(run.shootOff?.units).toEqual([
      { unitId: 'TEAM-A', label: 'Team Alpha', laneIds: [laneA, laneB] },
      { unitId: 'TEAM-B', label: 'Team Bravo', laneIds: [laneC, laneD] },
    ]);
    const started = run.entries.find((entry) => entry.entryType === 'SHOOT_OFF_STARTED');
    if (!started) throw new Error('Missing start entry');
    expect(started).not.toHaveProperty('stepSnapshot');
    expect(started).not.toHaveProperty('runId');
    started.metadata!.units![0]!.laneIds.pop();
    expect(run.shootOff!.units[0]!.laneIds).toEqual([laneA, laneB]);
    expect(
      service.getByCompetition(competitionId)!.entries.find((entry) => entry.id === started.id)?.metadata,
    ).toMatchObject({
      units: run.shootOff!.units,
    });

    while (run.currentStep) {
      const confirmed = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }

    const shots = [
      { laneId: laneA, shotId: '55555555-5555-4555-8555-555555555555', scoreX10: 105 },
      { laneId: laneB, shotId: '66666666-6666-4666-8666-666666666666', scoreX10: 100 },
      { laneId: laneC, shotId: '77777777-7777-4777-8777-777777777777', scoreX10: 109 },
      { laneId: laneD, shotId: '88888888-8888-4888-8888-888888888888', scoreX10: 98 },
    ];
    for (const [index, shot] of shots.entries()) {
      run = service.observeShootOffShot({
        runId: run.id,
        competitionId,
        iteration: 1,
        ...shot,
        x: null,
        y: null,
        firedAt: `2026-09-02T03:10:0${index}.000Z`,
      });
    }

    run = service.closeShootOffRound({
      runId: run.id,
      statement: 'Team Alpha has the unique lowest aggregate.',
      officialName: 'Jury A',
    });
    const closed = run.entries.find((entry) => entry.entryType === 'SHOOT_OFF_ROUND_CLOSED');
    if (!closed) throw new Error('Missing closed round');
    expect(closed.metadata).toMatchObject({
      minimumScoreX10: 205,
      eliminatedUnitId: 'TEAM-A',
      eliminatedLaneIds: [laneA, laneB],
      eliminatedLaneId: null,
      remainingTiedUnitIds: [],
      remainingTiedLaneIds: [],
      unitScores: [
        { unitId: 'TEAM-A', scoreX10: 205 },
        { unitId: 'TEAM-B', scoreX10: 207 },
      ],
    });
    expect(run.shootOffShots[0]).not.toHaveProperty('runId');
    const expected = structuredClone(run);
    closed.metadata!.eliminatedLaneIds.pop();
    closed.metadata!.unitScores[0]!.laneIds.pop();
    closed.metadata!.shots![0]!.scoreX10 = 0;
    run.shootOffShots[0]!.scoreX10 = 0;
    expect(service.getByCompetition(competitionId)).toEqual(expected);
  });

  it('projects a 25m five-shot shoot-off to hits while preserving every decimal source score', () => {
    const { service } = create25mService(ISSF_2026_P25_FINAL);
    let run = service.create({
      competitionId,
      competitionTypeId: 'P25_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    while (run.currentStep?.step.effect.type !== 'CHECKPOINT') {
      const confirmed = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep!.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }
    run = service.startShootOff({
      runId: run.id,
      checkpointStepId: run.currentStep.step.id,
      eligibleLaneIds: [laneA, laneB],
      reason: 'Rank 8 is tied.',
      officialName: 'Jury A',
    });
    expect(run.shootOff?.shotsPerLane).toBe(5);

    while (run.currentStep) {
      const confirmed = service.confirmStep({
        runId: run.id,
        stepId: run.currentStep.step.id,
        officialName: 'CRO A',
      });
      run = service.recordExecution({
        runId: run.id,
        confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
        status: 'DONE',
        statement: 'Completed',
        officialName: 'CRO A',
      });
    }

    const scores = new Map([
      [laneA, [102, 102, 102, 102, 102]],
      [laneB, [101, 102, 103, 90, 109]],
    ]);
    let shotNumber = 10;
    for (const [laneId, laneScores] of scores) {
      for (const scoreX10 of laneScores) {
        shotNumber += 1;
        run = service.observeShootOffShot({
          runId: run.id,
          competitionId,
          iteration: 1,
          laneId,
          shotId: `00000000-0000-4000-8000-${String(shotNumber).padStart(12, '0')}`,
          scoreX10,
          x: null,
          y: null,
          firedAt: '2026-09-02T03:10:00.000Z',
        });
      }
    }
    const laneBShots = run.shootOff?.shots.filter((shot) => shot.laneId === laneB) ?? [];
    expect(laneBShots.map((shot) => shot.sourceScoreX10).sort((left, right) => left - right)).toEqual([
      90, 101, 102, 103, 109,
    ]);
    expect(laneBShots.every((shot) => shot.scoreX10 === (shot.sourceScoreX10 >= 102 ? 10 : 0))).toBe(true);

    run = service.closeShootOffRound({
      runId: run.id,
      statement: 'Lane B has three hits and is the unique lowest.',
      officialName: 'Jury A',
    });
    expect(run.entries.find((entry) => entry.entryType === 'SHOOT_OFF_ROUND_CLOSED')?.metadata).toMatchObject({
      minimumScoreX10: 30,
      eliminatedLaneId: laneB,
      shotsPerLane: 5,
    });
  });
});

describe('LiveFinalOperationService', () => {
  it('creates the run with the Final script of the MQTT competition type', async () => {
    const { service } = createService();
    const competitionTypeOf = vi.fn(async () => 'AR60_FINAL');
    const live = new LiveFinalOperationService(service, { competitionTypeOf, executeStep: vi.fn() });

    const run = await live.create({
      competitionId,
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });

    expect(competitionTypeOf).toHaveBeenCalledWith(competitionId);
    expect(run).toMatchObject({ competitionTypeId: 'AR60_FINAL', rulePackId: ISSF_2026_AR60_FINAL.id });
  });

  it('refuses a run for a competition MQTT does not know', async () => {
    const { service } = createService();
    const live = new LiveFinalOperationService(service, { competitionTypeOf: async () => null, executeStep: vi.fn() });

    await expect(
      live.create({ competitionId, scheduledStartAt: '2026-09-02T03:00:00.000Z', officialName: 'CRO A' }),
    ).rejects.toThrow(`MQTT competition not found: ${competitionId}`);
    expect(service.getByCompetition(competitionId)).toBeNull();
  });

  function awaitingExecution(eventId?: string) {
    const { service } = createService();
    const run = service.create({
      competitionId,
      ...(eventId ? { eventId } : {}),
      competitionTypeId: 'AR60_FINAL',
      scheduledStartAt: '2026-09-02T03:00:00.000Z',
      officialName: 'CRO A',
    });
    const confirmed = service.confirmStep({ runId: run.id, stepId: run.currentStep!.step.id, officialName: 'Jury A' });
    const execute = vi.fn();
    return {
      service,
      execute,
      steps: new LiveFinalOperationService(service, {
        competitionTypeOf: async () => 'AR60_FINAL',
        executeStep: execute,
      }),
      runId: run.id,
      confirmationEntryId: confirmed.currentStep!.confirmationEntryId!,
      step: confirmed.currentStep!.step,
    };
  }

  it('rejects duplicate dispatch and abort only while a confirmed step is in flight', async () => {
    const { service, steps, execute, runId, confirmationEntryId } = awaitingExecution();
    const input = { runId, confirmationEntryId, officialName: 'CRO A' };
    execute.mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({ success: true, statement: 'Sent' });
    const first = steps.executeStep(input);
    const duplicate = steps.executeStep(input);
    await expect(first).rejects.toThrow('Connection lost');
    await expect(duplicate).rejects.toThrow('Final step execution is in progress');
    expect(execute).toHaveBeenCalledOnce();
    const retry = steps.executeStep(input);
    const abort = () => service.abort({ runId, officialName: 'CRO A', reason: 'End the operation' });
    expect(abort).toThrow('Final step execution is in progress');
    await retry;
    expect(execute).toHaveBeenCalledTimes(2);
    expect(abort).not.toThrow();
  });

  it('sends the confirmed step as the ledger recorded it and records the outcome', async () => {
    const { steps, execute, runId, confirmationEntryId, step } = awaitingExecution();
    execute.mockResolvedValue({
      success: true,
      command: { commandId, lanes: [{ status: 'done' }] },
      statement: 'Lane cue published',
    });

    const run = await steps.executeStep({
      runId,
      confirmationEntryId,
      acknowledgedRequirementIds: ['requirement-1'],
      officialName: 'CRO B',
    });

    expect(execute).toHaveBeenCalledWith({
      competitionId,
      runId,
      confirmationEntryId,
      branch: 'MAIN',
      iteration: 0,
      step,
      eligibleLaneIds: [],
      acknowledgedRequirementIds: ['requirement-1'],
      declaration: null,
    });
    expect(run.steps[0]!.executionAttempts).toEqual([
      expect.objectContaining({ status: 'DONE', commandId, statement: 'Lane cue published', officialName: 'CRO B' }),
    ]);
    expect(run.currentStep?.step.id).not.toBe(step.id);
  });

  it.each([
    {
      name: 'every failed Lane timed out',
      status: 'TIMEOUT',
      outcome: { success: false, command: { commandId, lanes: [{ status: 'done' }, { status: 'timeout' }] } },
      recordedCommandId: commandId,
    },
    {
      name: 'a failed Lane did not time out',
      status: 'ERROR',
      outcome: { success: false, command: { commandId, lanes: [{ status: 'timeout' }, { status: 'error' }] } },
      recordedCommandId: commandId,
    },
    {
      name: 'no Lane command failed',
      status: 'TIMEOUT',
      outcome: { success: false, command: null },
      recordedCommandId: null,
    },
  ])('records $status when $name', async ({ status, outcome, recordedCommandId }) => {
    const { steps, execute, runId, confirmationEntryId } = awaitingExecution();
    execute.mockResolvedValue({ ...outcome, statement: 'Lane outcome' });

    const run = await steps.executeStep({ runId, confirmationEntryId, officialName: 'CRO A' });

    expect(run.currentStep?.status).toBe('AWAITING_EXECUTION');
    expect(run.currentStep?.executionAttempts).toEqual([
      expect.objectContaining({ status, commandId: recordedCommandId, statement: 'Lane outcome' }),
    ]);
  });

  it('records a failure to send the step as an ERROR attempt before reporting it', async () => {
    const { service, steps, execute, runId, confirmationEntryId } = awaitingExecution();
    execute.mockRejectedValue(new Error('Lane broker is offline'));

    await expect(steps.executeStep({ runId, confirmationEntryId, officialName: 'CRO A' })).rejects.toThrow(
      /^Lane broker is offline$/,
    );
    expect(service.getByCompetition(competitionId)?.currentStep?.executionAttempts).toEqual([
      expect.objectContaining({ status: 'ERROR', commandId: null, statement: 'Lane broker is offline' }),
    ]);
  });

  it('refuses a confirmation that is not awaiting execution without recording an attempt', async () => {
    const { service, steps, execute, runId } = awaitingExecution();

    await expect(
      steps.executeStep({ runId, confirmationEntryId: '99999999-9999-4999-8999-999999999999', officialName: 'CRO A' }),
    ).rejects.toThrow('Confirmation 99999999-9999-4999-8999-999999999999 is not the current executable Final step');
    expect(execute).not.toHaveBeenCalled();
    expect(service.getByCompetition(competitionId)?.currentStep?.executionAttempts).toEqual([]);
  });

  it('records declaration confirmations on a step that declares nothing as an ERROR attempt', async () => {
    const { service, steps, execute, runId, confirmationEntryId } = awaitingExecution();

    await expect(
      steps.executeStep({
        runId,
        confirmationEntryId,
        declarationConfirmation: { finalProtestsResolved: true, resultProcessConfirmed: true },
        officialName: 'CRO A',
      }),
    ).rejects.toThrow('Declaration confirmations are only valid for RESULTS ARE FINAL');
    expect(execute).not.toHaveBeenCalled();
    expect(service.getByCompetition(competitionId)?.currentStep?.executionAttempts).toEqual([
      expect.objectContaining({
        status: 'ERROR',
        statement: 'Declaration confirmations are only valid for RESULTS ARE FINAL',
      }),
    ]);
  });
});
