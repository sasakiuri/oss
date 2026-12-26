// SPDX-License-Identifier: Apache-2.0

import { EstComplaintSignalContextSchema } from '@sasakiuri/saika-protocol/EstComplaintSignal';
import { describe, expect, it, vi } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { AR60_FINAL, P25 } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { EstComplaintSignalState, LaneEstComplaintContextSource } from '@/main/modules/est-complaint-signal';
import type { ILaneAssignmentReader } from '@/main/modules/lane-assignment';
import { LaneQualificationMalfunctionContextSource } from '@/main/modules/qualification-malfunction-signal';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Session } from '@/main/modules/session/domain/Session';
import type { Shot } from '@/main/modules/session/domain/Shot';
import type { ITimedTargetControl } from '@/main/modules/timed-target';

const competitionId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const shotId = '33333333-3333-4333-8333-333333333333';

function contextSource(
  options: {
    assigned?: boolean;
    withShot?: boolean;
    precision?: boolean;
    final?: boolean;
    competition?: 'none' | 'finished';
    session?: 'none' | 'finished';
    series?: 'missing';
  } = {},
) {
  const competition = {
    id: competitionId,
    sessionId,
    phase: options.competition === 'finished' ? 'FINISHED' : 'ACTIVE',
    currentStageIndex: 0,
    currentSeriesIndex: options.series === 'missing' ? 1 : 0,
    seriesShotCount: options.withShot === false ? 0 : 1,
    config: {
      ...(options.final
        ? {
            round: AR60_FINAL.config.round,
            rulePackIdentity: AR60_FINAL.config.rulePackIdentity,
            estComplaints: AR60_FINAL.config.estComplaints,
          }
        : {}),
      ...(options.precision ? { timedTarget: P25.config.timedTarget } : {}),
      stages: [
        {
          id: options.precision ? 'PRECISION_STAGE' : 'stage',
          scored: true,
          series: [{ maxShots: 10, purpose: 'STANDARD', timedTargetProgramId: 'rapid-4s' }],
        },
      ],
    },
  } as unknown as CompetitionState;
  const shot = {
    id: shotId,
    mode: { value: 'MATCH', isMatch: () => true },
    seriesNumber: 1,
    competitionContext: { competitionId, stageIndex: 0, seriesIndex: 0 },
    shotNumber: 1,
    timestamp: new Date('2026-09-04T00:00:00.000Z'),
    receivedAt: new Date('2026-09-04T00:00:00.100Z'),
  } as unknown as Shot;
  const session = {
    isFinished: options.session === 'finished',
    mode: { value: 'MATCH' },
    allShots: options.withShot === false ? [] : [shot],
  } as unknown as Session;
  const competitions = {
    findActive: vi.fn().mockResolvedValue(options.competition === 'none' ? null : competition),
  } as unknown as ICompetitionRepository;
  const sessions = {
    findById: vi.fn().mockResolvedValue(options.session === 'none' ? null : session),
  } as unknown as ISessionRepository;
  const assignments = {
    current: vi.fn().mockReturnValue(
      options.assigned === false
        ? null
        : {
            competitionId,
            athlete: { id: 'participant-12', name: 'Test Athlete', startNumber: 12 },
            assignedAt: '2026-09-04T00:00:00.000Z',
          },
    ),
  } as Pick<ILaneAssignmentReader, 'current'>;
  const timedTargets = {
    getState: vi.fn().mockReturnValue({
      competitionId,
      stageIndex: 0,
      seriesIndex: 0,
      programId: 'rapid-4s',
      exposureIndex: 0,
    }),
  } as unknown as Pick<ITimedTargetControl, 'getState'>;

  return new LaneEstComplaintContextSource({
    competitions,
    sessions,
    assignments,
    timedTargets,
    interruptions: { get: () => null },
  });
}

describe('LaneEstComplaintContextSource', () => {
  it('identifies a timed P25 match in a fresh session for complaints and malfunctions', async () => {
    const session = Session.create(Discipline.pistol25m(), 'RING').recordShot(
      new ImpactPoint(1, 0),
      new Score(100),
      new Date(),
      undefined,
      false,
      Mode.match(),
      {
        competitionContext: { competitionId, stageIndex: 1, seriesIndex: 0 },
      },
    );
    const state = CompetitionState.create(competitionId, session.id, P25.config)
      .startStage()
      .expireTimer()
      .advanceToNextStage()
      .startNextSeries()
      .recordShotInSeries();
    expect(session.mode.value).toBe('SIGHTING');
    const competitions = { findActive: vi.fn().mockResolvedValue(state) } as unknown as ICompetitionRepository;
    const sessions = { findById: vi.fn().mockResolvedValue(session) } as unknown as ISessionRepository;
    const assignments = {
      current: vi
        .fn()
        .mockReturnValue({ competitionId, athlete: { id: 'p', name: 'Athlete', startNumber: 1 }, assignedAt: null }),
    };
    const active = {
      competitionId,
      stageIndex: 1,
      seriesIndex: 0,
      programId: 'P25_MATCH_PRECISION_240',
      purpose: 'MATCH',
      phase: 'GREEN',
      exposureIndex: 0,
    };
    const timedTargets = { getState: vi.fn().mockReturnValue(active) };
    const interruptions = { get: vi.fn().mockReturnValue(null) };
    const sources = { competitions, sessions, assignments, timedTargets, interruptions };
    const complaint = new LaneEstComplaintContextSource(sources);
    const malfunction = new LaneQualificationMalfunctionContextSource(sources);
    await expect(complaint.capture()).resolves.toMatchObject({
      phase: 'MATCH',
      lastShot: { shotId: session.allShots[0]!.id, shotNumberInSeries: 1 },
      missingShotProcedure: { notification: 'BEFORE_NEXT_SHOT' },
    });
    await expect(malfunction.capture()).resolves.toMatchObject({ phase: 'MATCH', recordedShots: 1 });
    interruptions.get.mockReturnValue({ competitionId, status: 'SIGHTING' });
    await expect(complaint.capture()).resolves.toMatchObject({ phase: 'SIGHTING', lastShot: null });
    interruptions.get.mockReturnValue(null);
    for (const other of [
      { purpose: 'SIGHTING', programId: 'P25_SIGHTING_PRECISION_240' },
      { executionContext: { shotDisposition: 'ISOLATED', owner: 'qualification-recovery', referenceId: 'isolated' } },
      { seriesIndex: 1 },
      { phase: 'CANCELLED' },
    ]) {
      timedTargets.getState.mockReturnValue({ ...active, ...other });
      await expect(complaint.capture()).resolves.toMatchObject({ phase: 'SIGHTING', lastShot: null });
    }
  });

  it('preserves Final rule identity and procedures through immutable storage and the wire contract', async () => {
    const context = await contextSource({ final: true }).capture();
    const signal = EstComplaintSignalState.signal({ issue: 'SHOT_NOT_REGISTERED', context });
    const restored = EstComplaintSignalState.create({ ...signal, context: JSON.parse(JSON.stringify(signal.context)) });
    const decoded = EstComplaintSignalContextSchema.parse(restored.context);
    expect(decoded.rules?.round).toBe('FINAL');
    expect(decoded.rules?.identity).toEqual(AR60_FINAL.config.rulePackIdentity);
    expect(decoded.rules?.procedures).toEqual(AR60_FINAL.config.estComplaints?.procedures);
    expect(Object.isFrozen(signal.context.rules?.procedures)).toBe(true);
  });
  it('captures trusted athlete, competition and latest-shot context from Lane state', async () => {
    await expect(contextSource().capture()).resolves.toEqual({
      competitionId,
      sessionId,
      participantId: 'participant-12',
      participantName: 'Test Athlete',
      startNumber: '12',
      phase: 'MATCH',
      stageIndex: 0,
      seriesIndex: 0,
      seriesShotLimit: 10,
      recordedShots: 1,
      timedTargetProgramId: 'rapid-4s',
      exposureIndex: 0,
      lastShot: {
        shotId,
        shotNumberInSeries: 1,
        firedAt: '2026-09-04T00:00:00.000Z',
        receivedAt: '2026-09-04T00:00:00.100Z',
      },
    });
  });

  it('preserves the stage policy through the Lane signal and wire schema', async () => {
    const context = await contextSource({ precision: true }).capture();
    expect(context.missingShotProcedure?.notification).toBe('BEFORE_NEXT_SHOT');
    const signal = EstComplaintSignalState.signal({ issue: 'SHOT_NOT_REGISTERED', context });
    expect(EstComplaintSignalContextSchema.parse(signal.context).missingShotProcedure).toEqual(
      context.missingShotProcedure,
    );
  });

  it('allows target failures before a shot has been recorded', async () => {
    await expect(contextSource({ withShot: false }).capture()).resolves.toMatchObject({
      recordedShots: 0,
      lastShot: null,
    });
  });

  it('requires an athlete assignment rather than accepting identity from the Renderer', async () => {
    await expect(contextSource({ assigned: false }).capture()).rejects.toThrow('assigned athlete is required');
  });

  it('refuses a complaint without an active competition, session or series position', async () => {
    for (const competition of ['none', 'finished'] as const)
      await expect(contextSource({ competition }).capture()).rejects.toThrow(
        'An EST complaint can only be declared during an active competition',
      );
    await expect(contextSource({ assigned: false }).capture()).rejects.toThrow(
      'An assigned athlete is required to declare an EST complaint',
    );
    for (const session of ['none', 'finished'] as const)
      await expect(contextSource({ session }).capture()).rejects.toThrow(`Active session ${sessionId} is unavailable`);
    await expect(contextSource({ series: 'missing' }).capture()).rejects.toThrow(
      'The current competition stage and series are unavailable',
    );
  });
});
