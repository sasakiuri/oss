// SPDX-License-Identifier: Apache-2.0
import type { ReserveLaneTransferRequest } from '@sasakiuri/saika-protocol/ReserveLaneTransfer';
import { describe, expect, it } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { Timer } from '@/main/modules/competition/domain/Timer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import { StoredReserveLaneTransferState } from '@/main/modules/reserve-lane-transfer/infra/StoredReserveLaneTransferState';
import { LaneSafetyStopState } from '@/main/modules/safety-stop/domain/LaneSafetyStopState';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Series } from '@/main/modules/session/domain/Series';
import { Session } from '@/main/modules/session/domain/Session';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { shotWithEveryField, shotWithoutOptionalFields, shotWithZeroDeviceScore } from '../../../helpers/storedShots';

const competitionId = '11111111-1111-4111-8111-111111111111';
const request: ReserveLaneTransferRequest = {
  id: '44444444-4444-4444-8444-444444444444',
  competitionId,
  sourceLaneId: '22222222-2222-4222-8222-222222222222',
  destinationLaneId: '33333333-3333-4333-8333-333333333333',
  officialName: 'Jury',
  statement: 'IR 12: target replacement',
};

/** The parts of a Rule Pack round the transfer reads; the bundle copies the whole config as it is. */
const config = {
  name: 'Qualification',
  rulePackIdentity: { fingerprint: { algorithm: 'SHA-256', value: 'f'.repeat(64) } },
  stages: [
    { name: 'Preparation and Sighting', scored: false, series: [{ maxShots: 0 }] },
    { name: 'Match', scored: true, timer: { durationSeconds: 4500 }, series: [{ maxShots: 10 }] },
  ],
} as unknown as RoundConfig;

const session = Session.reconstruct({
  id: 'session-transfer',
  discipline: Discipline.airRifle10m(),
  mode: Mode.match(),
  series: [Series.create(1).addScore(new Score(0)).addScore(new Score(98))],
  allShots: [shotWithEveryField(), shotWithoutOptionalFields(), shotWithZeroDeviceScore()],
  startedAt: new Date('2026-12-17T01:00:00.000Z'),
  finishedAt: null,
  scoringMode: 'DECIMAL',
});

function competition(athleteTargetMode?: 'SIGHTING' | null): CompetitionState {
  return CompetitionState.reconstruct({
    id: competitionId,
    sessionId: session.id,
    config,
    phase: 'ACTIVE',
    currentStageIndex: 1,
    currentSeriesIndex: 0,
    seriesShotCount: 2,
    ...(athleteTargetMode === undefined ? {} : { athleteTargetMode }),
    timer: Timer.reconstruct(240, 4500),
    startedAt: 1_797_000_000_000,
    finishedAt: null,
  });
}

function capture(state: CompetitionState) {
  const port = new StoredReserveLaneTransferState(
    { findActive: async () => state, findById: async () => state } as unknown as ICompetitionRepository,
    { findById: async () => session } as unknown as ISessionRepository,
    { read: () => ({ athlete: { id: 'athlete', name: 'Alex', startNumber: 7 } }), restore: async () => undefined },
    {
      getState: () =>
        LaneSafetyStopState.create({
          safetyStopId: '55555555-5555-4555-8555-555555555555',
          status: 'STOPPED',
          reason: 'Transfer',
          stoppedBy: 'Jury',
          stoppedAt: new Date('2026-12-17T01:05:00.000Z'),
          timerSnapshot: {
            competitionId,
            remainingSeconds: 240,
            totalSeconds: 4500,
            frozenAt: new Date('2026-12-17T01:05:00.000Z'),
          },
        }),
    },
    { get: () => null } as unknown as ICompetitionInterruptionControl,
    { emit: () => undefined, on: () => () => undefined } as unknown as IEventBus,
  );
  return port.capture(request);
}

describe('reserve Lane transfer bundle format', () => {
  it('keeps the session, competition and assignment JSON of the bundle byte for byte', async () => {
    const absent = await capture(competition());
    const cleared = await capture(competition(null));
    const selected = await capture(competition('SIGHTING'));

    expect(cleared.sessionJson).toBe(absent.sessionJson);
    expect(selected.sessionJson).toBe(absent.sessionJson);
    await expect(
      [
        'sessionJson',
        absent.sessionJson,
        'competitionJson without an athlete selection',
        absent.competitionJson,
        'competitionJson with a cleared athlete selection',
        cleared.competitionJson,
        'competitionJson with a SIGHTING athlete selection',
        selected.competitionJson,
        'assignmentJson',
        absent.assignmentJson,
        'summary',
        JSON.stringify(absent.summary),
        '',
      ].join('\n'),
    ).toMatchFileSnapshot('./transfer-bundle-format.txt');
  });
});
