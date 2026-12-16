// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GetCompetitionStateToken } from '@/main/modules/competition';
import { createGetCompetitionStateHandler } from '@/main/modules/competition/application/handlers/GetCompetitionStateHandler';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import { RpcRequestHandler } from '@/main/modules/mqtt/application/RpcRequestHandler';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { GetSessionScoreToken, GetShotHistoryToken } from '@/main/modules/session';
import { createGetSessionScoreHandler } from '@/main/modules/session/application/handlers/GetSessionScoreHandler';
import { createGetShotHistoryHandler } from '@/main/modules/session/application/handlers/GetShotHistoryHandler';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Series } from '@/main/modules/session/domain/Series';
import { Session } from '@/main/modules/session/domain/Session';
import type { IShotObservationRepository } from '@/main/modules/shot-observation/domain/IShotObservationRepository';
import type { ShotObservationEvidence } from '@/main/modules/shot-observation/domain/ShotObservationEvidence';
import { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';

import { athleteCompetition, selectAthlete } from '../../../../helpers/athleteCompetition';
import { flushPromises } from '../../../../helpers/flushPromises';
import {
  shotWithEveryField,
  shotWithoutOptionalFields,
  shotWithZeroDeviceScore,
} from '../../../../helpers/storedShots';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const COMPETITION_ID = '550e8400-e29b-41d4-a716-446655440000';
const LANE_ID = '660e8400-e29b-41d4-a716-446655440001';
const SESSION_ID = '880e8400-e29b-41d4-a716-446655440003';

const session = Session.reconstruct({
  id: SESSION_ID,
  discipline: Discipline.airRifle10m(),
  mode: Mode.match(),
  series: [Series.create(1).addScore(new Score(0)).addScore(new Score(98))],
  allShots: [shotWithEveryField(), shotWithoutOptionalFields(), shotWithZeroDeviceScore()],
  startedAt: new Date('2026-12-17T01:00:00.000Z'),
  finishedAt: null,
  scoringMode: 'DECIMAL',
});
const competition = selectAthlete(athleteCompetition(), 'SIGHTING');
const nullifiedExtras = [
  {
    observationId: 'cccccccc-0000-4000-8000-000000000001',
    receivedAt: new Date('2026-12-17T01:00:04.000Z'),
    deviceScoreX10: 101,
    reportedMode: 'MATCH',
    detail: 'Extra shot in a completed position',
    competition: {
      competitionId: competition.id,
      phase: 'ACTIVE',
      stageIndex: competition.currentStageIndex,
      seriesIndex: competition.currentSeriesIndex,
      stageScored: true,
    },
  },
  {
    observationId: 'cccccccc-0000-4000-8000-000000000002',
    receivedAt: new Date('2026-12-17T01:00:05.000Z'),
    deviceScoreX10: null,
    reportedMode: null,
    detail: null,
    competition: null,
  },
] as unknown as ShotObservationEvidence[];

describe('MQTT lane query results', () => {
  let published: string[];
  let deliver: (topic: string, payload: Buffer) => void;
  let handler: RpcRequestHandler;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-17T02:00:00.000Z'));
    published = [];
    const sessions = { findById: async (id: string) => (id === SESSION_ID ? session : null) } as ISessionRepository;
    const competitions = { findById: async () => competition } as unknown as ICompetitionRepository;
    const observations = {
      findById: async () => ({ reportedMode: 'MATCH' }),
      findBySessionAndOutcome: async () => nullifiedExtras,
    } as unknown as IShotObservationRepository;
    const interruption = LaneInterruptionRecord.create({
      competitionId: competition.id,
      interruptionId: 'interruption-1',
      status: 'PAUSED',
      pausedAt: new Date('2026-12-17T01:30:00.000Z'),
      capturedAt: new Date('2026-12-17T01:30:00.000Z'),
      capturedRemainingSeconds: 300,
      capturedTotalSeconds: 4500,
      restartHold: true,
    });
    const queryBus = new QueryBus();
    queryBus.register(GetShotHistoryToken, createGetShotHistoryHandler(sessions, observations, competitions));
    queryBus.register(GetSessionScoreToken, createGetSessionScoreHandler(sessions));
    queryBus.register(
      GetCompetitionStateToken,
      createGetCompetitionStateHandler(
        competitions,
        { findById: async () => session } as unknown as ISessionRepository,
        {
          get: () => interruption,
        } as unknown as ICompetitionInterruptionControl,
      ),
    );
    const mqttClient = {
      publish: vi.fn(async (_topic: string, payload: string) => {
        published.push(payload);
      }),
      subscribe: vi.fn(async () => undefined),
      unsubscribe: vi.fn(async () => undefined),
      onMessage: vi.fn((listener: (topic: string, payload: Buffer) => void) => {
        deliver = listener;
        return () => undefined;
      }),
      isConnected: vi.fn(() => true),
    } as unknown as IMqttClientService;
    handler = new RpcRequestHandler(mqttClient, { laneId: () => LANE_ID }, queryBus);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function ask(requestId: string, method: string, params: object): Promise<string> {
    await handler.subscribe(COMPETITION_ID);
    const before = published.length;
    deliver(
      `saika/competition/${COMPETITION_ID}/lane/${LANE_ID}/query/${requestId}/request`,
      Buffer.from(JSON.stringify({ requestId, method, params })),
    );
    await flushPromises();
    expect(published).toHaveLength(before + 1);
    return published.at(-1)!;
  }

  it('publishes the shot list, score and competition state responses byte for byte', async () => {
    const responses = [
      'get-shot-list',
      await ask('770e8400-e29b-41d4-a716-446655440011', 'get-shot-list', { sessionId: SESSION_ID }),
      'get-score',
      await ask('770e8400-e29b-41d4-a716-446655440012', 'get-score', { sessionId: SESSION_ID }),
      'get-competition-state',
      await ask('770e8400-e29b-41d4-a716-446655440013', 'get-competition-state', {}),
      'error',
      await ask('770e8400-e29b-41d4-a716-446655440014', 'get-score', {
        sessionId: '880e8400-e29b-41d4-a716-446655440099',
      }),
      '',
    ];

    await expect(responses.join('\n')).toMatchFileSnapshot('./rpc-results.txt');
  });
});
