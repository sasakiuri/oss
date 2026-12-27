import { relayQueries } from './relayQueries';
// SPDX-License-Identifier: Apache-2.0
import { filingFor } from '../../../../../helpers/eventDefinitions';
import { LaneScorePayloadSchema } from '@sasakiuri/saika-protocol/LaneScore';
import { ISSF_2026_P25_FINAL, ISSF_2026_RFPM_FINAL } from '@sasakiuri/saika-rules';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PublishMqttResultsHandler } from '@/main/modules/results/application/commands/PublishMqttResultsHandler';
import { matchesResultProjection } from '@/main/modules/results/application/commands/laneScoreSnapshot';
import type { PublishMqttResultLane } from '@/main/modules/results/application/commands/PublishMqttResults';
import type { IResultRepository } from '@/main/modules/results/domain/IResultRepository';
import { Result } from '@/main/modules/results/domain/Result';
import { GetFiringPointAssignmentsByRelayToken, type IEventDefinitionReader } from '@/main/modules/championship';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';
import { BP60 } from '@/shared/competitionTypes/definitions/BP60';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { IssfStandardStrategy } from '@/shared/competitionTypes/strategies/IssfStandardStrategy';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const LANE_ID = '33333333-3333-4333-8333-333333333333';
const PARTICIPANT_ID = '44444444-4444-4444-8444-444444444444';
const SESSION_ID = '55555555-5555-4555-8555-555555555555';
const SECOND_PARTICIPANT_ID = '66666666-6666-4666-8666-666666666666';

function createLaneResultData({
  totalScoreX10 = 205,
  participantId = PARTICIPANT_ID,
}: {
  totalScoreX10?: number;
  participantId?: string;
} = {}): PublishMqttResultLane {
  return {
    laneId: LANE_ID,
    assignment: {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      athlete: {
        startNumber: 1,
        id: participantId,
        name: 'Alex Smith',
        teamName: 'Tokyo',
      },
      assignedAt: '2026-08-26T00:00:00.000Z',
      publishedAt: '2026-08-26T00:00:00.000Z',
    },
    score: {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      sessionId: SESSION_ID,
      totalScoreX10,
      totalShotCount: 2,
      acc: 'DECIMAL',
      stages: [
        {
          stageIndex: 1,
          stageName: 'Match',
          stageTotalX10: totalScoreX10,
          series: [
            {
              seriesIndex: 0,
              shots: [totalScoreX10 - 100, 100],
              seriesTotalX10: totalScoreX10,
              isComplete: true,
            },
          ],
        },
      ],
      publishedAt: '2026-08-26T00:00:00.000Z',
    },
    shots: [],
  };
}

describe('PublishMqttResultsHandler', () => {
  // No archived original is disputed or still undecoded unless a test says so.
  const noReviews = { assess: () => [] };
  const noPendingOriginals = { findPending: () => [] };
  let repository: IResultRepository;
  let handler: ReturnType<typeof filingFor>;
  let competitionTypeRegistry: CompetitionTypeRegistry;
  let eventType: string;
  let events: Pick<IEventDefinitionReader, 'find'>;
  let queryBus: ReturnType<typeof relayQueries>;

  beforeEach(() => {
    repository = {
      replaceByCompetitionId: vi.fn(),
      findById: vi.fn(),
      findByEventId: vi.fn(),
      findByEventIdAndRelay: vi.fn().mockReturnValue([]),
      findByCompetitionId: vi.fn().mockReturnValue([]),
      findByParticipantId: vi.fn(),
      updateStatus: vi.fn(),
      recordSourceHold: vi.fn(),
      transaction: vi.fn((file) => file()),
    };
    queryBus = relayQueries([
      {
        firingPointNumber: 1,
        participantId: PARTICIPANT_ID,
        playerName: 'Canonical Athlete',
        familyName: 'Athlete',
        affiliation: 'Canonical Team',
      },
      {
        firingPointNumber: 2,
        participantId: SECOND_PARTICIPANT_ID,
        playerName: 'Second Athlete',
        familyName: 'Athlete',
        affiliation: 'Second Team',
      },
    ]);
    vi.spyOn(queryBus, 'execute');
    competitionTypeRegistry = new CompetitionTypeRegistry();
    competitionTypeRegistry.registerStrategy(new IssfStandardStrategy());
    competitionTypeRegistry.register(BR60S);
    competitionTypeRegistry.register(BP60);
    eventType = BR60S.id;
    events = { find: () => competitionTypeRegistry.get(eventType) };
    handler = filingFor(
      events,
      'qualification',
      new PublishMqttResultsHandler(
        queryBus,
        repository,
        { findByCompetition: () => [] },
        noReviews,
        noPendingOriginals,
      ),
    );
  });

  it('files the independent entrant when two returns arrive in one command', async () => {
    const first = createLaneResultData();
    const other = createLaneResultData({ participantId: SECOND_PARTICIPANT_ID });
    const otherLane = '77777777-7777-4777-8777-777777777777';
    const second = {
      ...other,
      laneId: otherLane,
      score: { ...other.score!, laneId: otherLane },
      assignment: { ...other.assignment!, laneId: otherLane },
    };
    const archived = [70, 80].map((v, i) => ({
      id: 'row-' + i,
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      sessionId: SESSION_ID,
      shotId: 'same',
      sourceObservationId: 'same-source',
      observedAt: new Date(0),
      payloadJson: JSON.stringify({ shotId: 'same', rawScoreX10: v }),
    }));
    const filing = filingFor(
      events,
      'qualification',
      new PublishMqttResultsHandler(
        queryBus,
        repository,
        { findByCompetition: () => archived } as never,
        noReviews,
        noPendingOriginals,
      ),
    );
    const response = await filing.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [first, second],
    });
    expect(response.savedCount).toBe(1);
    expect(response.errors).toHaveLength(1);
    const stored = vi.mocked(repository.replaceByCompetitionId).mock.calls[0]!;
    expect(stored[3].map((r) => r.participantId.value)).toEqual([SECOND_PARTICIPANT_ID]);
    expect(stored[4]?.get(PARTICIPANT_ID)?.held).toBe(true);
  });

  it('names only an archived-source failure as one, and reports a filing failure as itself', async () => {
    const command = {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData()],
    };
    const unreadable = filingFor(
      events,
      'qualification',
      new PublishMqttResultsHandler(
        queryBus,
        repository,
        {
          findByCompetition: () => {
            throw new Error('Archived journal is unreadable');
          },
        },
        noReviews,
        noPendingOriginals,
      ),
    );
    await expect(unreadable.execute(command)).resolves.toEqual({
      savedCount: 0,
      errors: ['Cannot verify archived sources: Archived journal is unreadable'],
    });

    vi.mocked(repository.findByCompetitionId).mockImplementationOnce(() => {
      throw new Error('SQLITE_IOERR: disk I/O error');
    });
    await expect(handler.execute(command)).resolves.toEqual({
      savedCount: 0,
      errors: ['SQLITE_IOERR: disk I/O error'],
    });
  });

  it('does not replace results when the assignment query fails', async () => {
    vi.mocked(queryBus.execute).mockRejectedValueOnce(new Error('Assignments could not be read'));
    await expect(
      handler.execute({
        competitionId: COMPETITION_ID,
        competitionTypeId: 'BR60S',
        eventId: EVENT_ID,
        relayNumber: 2,
        lanes: [createLaneResultData()],
      }),
    ).rejects.toThrow('Assignments could not be read');
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('refuses an explicitly unverified original before handing a qualification return to storage', async () => {
    const lane = createLaneResultData();
    lane.score = LaneScorePayloadSchema.parse({
      ...lane.score!,
      finalSnapshotCommandId: EVENT_ID,
      sourceAssignment: null,
    });
    const result = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [lane],
    });
    expect(result).toEqual({
      savedCount: 0,
      errors: [`Unverified source assignment for archived session ${SESSION_ID}`],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('refuses a completed original from a different entrant before the first result is filed', async () => {
    const lane = createLaneResultData();
    Object.assign(lane.score!, {
      sourceAssignment: {
        participantId: SECOND_PARTICIPANT_ID,
        assignedAt: lane.assignment!.assignedAt,
        sessionStartedAt: '2026-08-26T00:10:00.000Z',
      },
    });
    const result = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [lane],
    });
    expect(result.savedCount).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it.each([
    ['.12340001', '.12340002', '.12340002', false, 1],
    ['.12', '.12000001', '.1200000100', false, 1],
    ['.12000001', '.12', '.12000002', false, 0],
    ['.1200', '.12', '.12', false, 0],
    ['.12340002', '.12340001', '.123400010', true, 0],
    ['.12340001', '.12340002', '.12340001', true, 0],
    ['.12340001', '.12340002', '.123400015', false, 0],
    ['.12340002', '.12340001', '.1234000200', true, 1],
    ['', '.0000', '', true, 1],
    ['.12', '.130', '.129', false, 0],
  ] as const)(
    'compares source assignment %s, start %s and publication %s at wire precision (registered %s)',
    async (assigned, started, published, registered, expected) => {
      const lane = createLaneResultData();
      const at = (fraction: string) => `2026-08-26T00:00:00${fraction}Z`;
      lane.score = LaneScorePayloadSchema.parse({
        ...lane.score!,
        sourceAssignment: {
          participantId: PARTICIPANT_ID,
          assignedAt: at(assigned),
          sessionStartedAt: at(started),
          ...(registered ? { registeredSessionId: SESSION_ID } : {}),
        },
        publishedAt: at(published),
      });
      const result = await handler.execute({
        competitionId: COMPETITION_ID,
        competitionTypeId: 'BR60S',
        eventId: EVENT_ID,
        relayNumber: 2,
        lanes: [lane],
      });
      expect(result.savedCount).toBe(expected);
      expect(result.errors).toHaveLength(1 - expected);
      expect(repository.replaceByCompetitionId).toHaveBeenCalledTimes(expected);
    },
  );

  it('saves a tournament result from the final MQTT assignment and score', async () => {
    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [
        {
          laneId: LANE_ID,
          assignment: {
            competitionId: COMPETITION_ID,
            laneId: LANE_ID,
            athlete: {
              startNumber: 1,
              id: PARTICIPANT_ID,
              name: 'Alex Smith',
              teamName: 'Tokyo',
            },
            assignedAt: '2026-08-26T00:00:00.000Z',
            publishedAt: '2026-08-26T00:00:00.000Z',
          },
          score: {
            competitionId: COMPETITION_ID,
            laneId: LANE_ID,
            sessionId: SESSION_ID,
            totalScoreX10: 205,
            totalShotCount: 2,
            acc: 'DECIMAL',
            stages: [
              {
                stageIndex: 1,
                stageName: 'Match',
                stageTotalX10: 205,
                series: [
                  {
                    seriesIndex: 0,
                    shots: [105, 100],
                    seriesTotalX10: 205,
                    isComplete: true,
                  },
                ],
              },
            ],
            publishedAt: '2026-08-26T00:00:00.000Z',
          },
          shots: [],
        },
      ],
    });

    expect(response).toEqual({ savedCount: 1, errors: [] });
    expect(repository.replaceByCompetitionId).toHaveBeenCalledExactlyOnceWith(
      EVENT_ID,
      2,
      COMPETITION_ID,
      [expect.anything()],
      new Map([[PARTICIPANT_ID, { id: SESSION_ID, assignment: undefined }]]),
    );
    const saved = vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]!;
    expect(saved).toMatchObject({
      playerName: 'Canonical Athlete',
      familyName: 'Athlete',
      affiliation: 'Canonical Team',
      totalScore: 20.5,
      relayNumber: 2,
      sourceCompetitionId: COMPETITION_ID,
      sourceLaneId: LANE_ID,
    });
    expect(saved.seriesScores.slice(0, 2)).toEqual([20.5, 0]);
    expect(saved.shots.slice(0, 3)).toEqual([10.5, 10, 0]);
  });

  it('attaches independent X and decimal evidence without changing the retained score', async () => {
    const lane = createLaneResultData();
    lane.shots = [
      {
        laneId: LANE_ID,
        shotId: '77777777-7777-4777-8777-777777777777',
        x: 0,
        y: 0,
        rawScoreX10: 105,
        deviceScoreX10: 104,
        calculatedScoreX10: 106,
        effectiveScoreX10: 105,
        innerTen: true,
        mode: 'MATCH',
        timestamp: '2026-08-26T00:00:00.000Z',
        competitionId: COMPETITION_ID,
        sessionId: SESSION_ID,
        stageIndex: 1,
        scored: true,
        seriesIndex: 0,
        shotNumberInSeries: 1,
        isRecorded: true,
        isReplay: false,
        publishedAt: '2026-08-26T00:00:00.010Z',
      },
      {
        laneId: LANE_ID,
        shotId: '88888888-8888-4888-8888-888888888888',
        x: 1,
        y: 0,
        rawScoreX10: 100,
        calculatedScoreX10: 101,
        effectiveScoreX10: 100,
        innerTen: false,
        mode: 'MATCH',
        timestamp: '2026-08-26T00:00:01.000Z',
        competitionId: COMPETITION_ID,
        sessionId: SESSION_ID,
        stageIndex: 1,
        scored: true,
        seriesIndex: 0,
        shotNumberInSeries: 2,
        isRecorded: true,
        isReplay: false,
        publishedAt: '2026-08-26T00:00:01.010Z',
      },
    ];

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [lane],
    });

    expect(response).toEqual({ savedCount: 1, errors: [] });
    const saved = vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]!;
    expect(saved.totalScore).toBe(20.5);
    expect(saved.rankingShots).toHaveLength(60);
    expect(saved.rankingShots.slice(0, 2)).toEqual([
      {
        ringScore: 10,
        decimalScore: 10.4,
        decimalScoreSource: 'DEVICE',
        innerTen: true,
        innerTenSource: 'CALCULATED',
        scoreConflict: true,
        shotId: lane.shots[0]!.shotId,
        seriesIndex: 0,
      },
      {
        ringScore: 10,
        decimalScore: null,
        decimalScoreSource: null,
        innerTen: false,
        innerTenSource: 'CALCULATED',
        scoreConflict: false,
        shotId: lane.shots[1]!.shotId,
        seriesIndex: 0,
      },
    ]);
  });

  it('uses canonical tournament identity instead of echoed MQTT athlete text', async () => {
    const lane = createLaneResultData();
    lane.assignment = {
      ...lane.assignment!,
      athlete: {
        ...lane.assignment!.athlete!,
        name: 'Altered Lane Name',
        teamName: 'Altered Lane Team',
      },
    };

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [lane],
    });

    expect(response).toEqual({ savedCount: 1, errors: [] });
    expect(vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]).toMatchObject({
      playerName: 'Canonical Athlete',
      affiliation: 'Canonical Team',
    });
  });

  it('does not restore pre-reset shot events when the retained score has no shots', async () => {
    const lane = createLaneResultData({ totalScoreX10: 0 });
    lane.score = {
      ...lane.score!,
      totalShotCount: 0,
      stages: [
        {
          stageIndex: 1,
          stageName: 'Match',
          stageTotalX10: 0,
          series: [
            {
              seriesIndex: 0,
              shots: [],
              seriesTotalX10: 0,
              isComplete: false,
            },
          ],
        },
      ],
    };
    lane.shots = [
      {
        laneId: LANE_ID,
        shotId: '77777777-7777-4777-8777-777777777777',
        x: 0,
        y: 0,
        rawScoreX10: 105,
        innerTen: false,
        mode: 'MATCH',
        timestamp: '2026-08-26T00:00:00.000Z',
        competitionId: COMPETITION_ID,
        sessionId: SESSION_ID,
        stageIndex: 1,
        scored: true,
        seriesIndex: 0,
        shotNumberInSeries: 1,
        isRecorded: true,
        isReplay: false,
        publishedAt: '2026-08-26T00:00:00.000Z',
      },
    ];

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [lane],
    });

    expect(response).toEqual({ savedCount: 1, errors: [] });
    const saved = vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]!;
    expect(saved.totalScore).toBe(0);
    expect(saved.shots.every((shot) => shot === 0)).toBe(true);
  });

  it('does not save a Lane whose assignment or score belongs to another competition', async () => {
    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 1,
      lanes: [{ laneId: LANE_ID, assignment: null, score: null, shots: [] }],
    });

    expect(response.savedCount).toBe(0);
    expect(response.errors).toEqual([`Lane ${LANE_ID} has no tournament athlete assigned`]);
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('rejects a Lane score whose scoring mode differs from the event type', async () => {
    const lane = createLaneResultData();
    lane.score = { ...lane.score!, acc: 'RING' };

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [lane],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining('BR60S requires DECIMAL')],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('does not erase an existing relay when no Lane result data is available', async () => {
    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 1,
      lanes: [],
    });

    expect(response).toMatchObject({ savedCount: 0, errors: [expect.stringContaining('has no Lane result data')] });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('rejects projected hit counts when the event requires ordinary decimal scores', async () => {
    const lane = createLaneResultData();
    lane.score = LaneScorePayloadSchema.parse({
      ...lane.score!,
      resultProjection: ISSF_2026_P25_FINAL.capabilities.resultProjection!,
      totalScoreX10: 10,
      sourceTotalScoreX10: 205,
      stages: [
        {
          stageIndex: 1,
          stageName: 'Match',
          stageTotalX10: 10,
          sourceStageTotalX10: 205,
          series: [
            {
              seriesIndex: 0,
              shots: [10, 0],
              seriesTotalX10: 10,
              sourceShotsX10: [105, 100],
              sourceSeriesTotalX10: 205,
              isComplete: false,
            },
          ],
        },
      ],
    });
    const definition = competitionTypeFromRulePack(ISSF_2026_P25_FINAL);
    expect(matchesResultProjection(definition, lane.score)).toBe(true);
    expect(matchesResultProjection(definition, createLaneResultData().score!)).toBe(false);
    expect(matchesResultProjection(competitionTypeFromRulePack(ISSF_2026_RFPM_FINAL), lane.score)).toBe(false);
    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [lane],
    });
    expect(response).toMatchObject({ savedCount: 0, errors: [expect.stringContaining('result projection')] });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('rejects a Lane athlete who belongs to a different relay', async () => {
    const staleParticipantId = '77777777-7777-4777-8777-777777777777';
    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData({ participantId: staleParticipantId })],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining(`Participant ${staleParticipantId} on Lane ${LANE_ID} is not assigned`)],
    });
    expect(queryBus.execute).toHaveBeenCalledTimes(1);
    expect(queryBus.execute).toHaveBeenCalledWith(GetFiringPointAssignmentsByRelayToken, {
      eventId: EVENT_ID,
      relayNumber: 2,
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('does not partially update results when any requested Lane is invalid', async () => {
    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 1,
      lanes: [
        {
          laneId: LANE_ID,
          assignment: {
            competitionId: COMPETITION_ID,
            laneId: LANE_ID,
            athlete: {
              startNumber: 1,
              id: PARTICIPANT_ID,
              name: 'Alex Smith',
            },
            assignedAt: '2026-08-26T00:00:00.000Z',
            publishedAt: '2026-08-26T00:00:00.000Z',
          },
          score: {
            competitionId: COMPETITION_ID,
            laneId: LANE_ID,
            sessionId: SESSION_ID,
            totalScoreX10: 100,
            totalShotCount: 1,
            acc: 'DECIMAL',
            stages: [
              {
                stageIndex: 1,
                stageName: 'Match',
                stageTotalX10: 100,
                series: [
                  {
                    seriesIndex: 0,
                    shots: [100],
                    seriesTotalX10: 100,
                    isComplete: false,
                  },
                ],
              },
            ],
            publishedAt: '2026-08-26T00:00:00.000Z',
          },
          shots: [],
        },
        {
          laneId: '66666666-6666-4666-8666-666666666666',
          assignment: null,
          score: null,
          shots: [],
        },
      ],
    });

    expect(response).toMatchObject({ savedCount: 0, errors: [expect.stringContaining('has no tournament athlete')] });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('rejects duplicate participant assignments instead of silently replacing a result', async () => {
    const lane: PublishMqttResultLane = {
      laneId: LANE_ID,
      assignment: {
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        athlete: {
          startNumber: 1,
          id: PARTICIPANT_ID,
          name: 'Alex Smith',
        },
        assignedAt: '2026-08-26T00:00:00.000Z',
        publishedAt: '2026-08-26T00:00:00.000Z',
      },
      score: {
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
        sessionId: SESSION_ID,
        totalScoreX10: 100,
        totalShotCount: 1,
        acc: 'DECIMAL',
        stages: [],
        publishedAt: '2026-08-26T00:00:00.000Z',
      },
      shots: [],
    };
    const duplicateLaneId = '66666666-6666-4666-8666-666666666666';
    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 1,
      lanes: [
        lane,
        {
          ...lane,
          laneId: duplicateLaneId,
          assignment: { ...lane.assignment!, laneId: duplicateLaneId },
          score: {
            ...lane.score!,
            laneId: duplicateLaneId,
            sessionId: '77777777-7777-4777-8777-777777777777',
          },
        },
      ],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining(`Participant ${PARTICIPANT_ID} is assigned to multiple Lanes`)],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('does not replace a participant result from another relay', async () => {
    vi.mocked(repository.findByParticipantId).mockReturnValue({
      eventId: { value: EVENT_ID },
      relayNumber: 1,
    } as never);

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [
        {
          laneId: LANE_ID,
          assignment: {
            competitionId: COMPETITION_ID,
            laneId: LANE_ID,
            athlete: {
              startNumber: 1,
              id: PARTICIPANT_ID,
              name: 'Alex Smith',
            },
            assignedAt: '2026-08-26T00:00:00.000Z',
            publishedAt: '2026-08-26T00:00:00.000Z',
          },
          score: {
            competitionId: COMPETITION_ID,
            laneId: LANE_ID,
            sessionId: SESSION_ID,
            totalScoreX10: 100,
            totalShotCount: 1,
            acc: 'DECIMAL',
            stages: [],
            publishedAt: '2026-08-26T00:00:00.000Z',
          },
          shots: [],
        },
      ],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining(`Participant ${PARTICIPANT_ID} already has a result`)],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('allows a later competition to correct an unconfirmed result in the same relay', async () => {
    const otherCompetitionId = '88888888-8888-4888-8888-888888888888';
    vi.mocked(repository.findByParticipantId).mockReturnValue({
      eventId: { value: EVENT_ID },
      relayNumber: 2,
      sourceCompetitionId: otherCompetitionId,
      status: 'published',
    } as never);

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData()],
    });

    expect(response).toEqual({ savedCount: 1, errors: [] });
    expect(repository.replaceByCompetitionId).toHaveBeenCalledWith(
      EVENT_ID,
      2,
      COMPETITION_ID,
      [expect.anything()],
      new Map([[PARTICIPANT_ID, { id: SESSION_ID, assignment: undefined }]]),
    );
    expect(vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]).toMatchObject({
      sourceCompetitionId: COMPETITION_ID,
    });
  });

  it('does not replace a confirmed result owned by another competition', async () => {
    const otherCompetitionId = '88888888-8888-4888-8888-888888888888';
    vi.mocked(repository.findByParticipantId).mockReturnValue({
      eventId: { value: EVENT_ID },
      relayNumber: 2,
      sourceCompetitionId: otherCompetitionId,
      status: 'confirmed',
    } as never);

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData()],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining(`has a confirmed result from competition ${otherCompetitionId}`)],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('does not require confirmed results from another competition in the relay', async () => {
    vi.mocked(repository.findByEventIdAndRelay).mockReturnValue([
      {
        participantId: { value: SECOND_PARTICIPANT_ID },
        status: 'confirmed',
      } as never,
    ]);

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData()],
    });

    expect(response).toEqual({ savedCount: 1, errors: [] });
    expect(repository.findByCompetitionId).toHaveBeenCalledWith(EVENT_ID, 2, COMPETITION_ID);
    expect(repository.findByEventIdAndRelay).not.toHaveBeenCalled();
  });

  it('preserves an identical confirmed result during an idempotent publication retry', async () => {
    const command = {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData()],
    };
    await handler.execute(command);
    const published = vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]!;
    const confirmed = confirmedCopy(published);
    vi.mocked(repository.findByParticipantId).mockReturnValue(confirmed);
    vi.mocked(repository.findByCompetitionId).mockReturnValue([confirmed]);
    vi.mocked(repository.replaceByCompetitionId).mockClear();

    const response = await handler.execute(command);

    expect(response).toEqual({ savedCount: 1, errors: [] });
    expect(repository.replaceByCompetitionId).toHaveBeenCalledWith(
      EVENT_ID,
      2,
      COMPETITION_ID,
      [confirmed],
      new Map([[PARTICIPANT_ID, { id: SESSION_ID, assignment: undefined }]]),
    );
  });

  it('does not attach swapped Lane sessions to confirmed results with unchanged scores', async () => {
    const otherLane = '77777777-7777-4777-8777-777777777777';
    const otherSession = '88888888-8888-4888-8888-888888888888';
    function snapshot(laneId: string, sessionId: string, participantId: string) {
      const lane = createLaneResultData({ participantId });
      const assignedAt = lane.assignment!.assignedAt!;
      return {
        ...lane,
        laneId,
        assignment: { ...lane.assignment!, laneId },
        score: {
          ...lane.score!,
          laneId,
          sessionId,
          sourceAssignment: { participantId, assignedAt, sessionStartedAt: assignedAt, registeredSessionId: sessionId },
        },
      };
    }
    const command = {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [snapshot(LANE_ID, SESSION_ID, PARTICIPANT_ID), snapshot(otherLane, otherSession, SECOND_PARTICIPANT_ID)],
    };
    await expect(handler.execute(command)).resolves.toEqual({ savedCount: 2, errors: [] });
    const replace = vi.mocked(repository.replaceByCompetitionId);
    const confirmed = replace.mock.calls[0]![3].map(confirmedCopy);
    vi.mocked(repository.findByParticipantId).mockImplementation(
      (id) => confirmed.find((result) => result.participantId.value === id) ?? null,
    );
    vi.mocked(repository.findByCompetitionId).mockReturnValue(confirmed);
    replace.mockClear();
    const swapped = {
      ...command,
      lanes: [snapshot(LANE_ID, SESSION_ID, SECOND_PARTICIPANT_ID), snapshot(otherLane, otherSession, PARTICIPANT_ID)],
    };
    await expect(handler.execute(swapped)).resolves.toMatchObject({
      savedCount: 0,
      errors: [
        expect.stringContaining('has a confirmed result that differs'),
        expect.stringContaining('has a confirmed result that differs'),
      ],
    });
    expect(replace).not.toHaveBeenCalled();
  });

  it('does not overwrite a confirmed result with different Lane data', async () => {
    const originalCommand = {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData()],
    };
    await handler.execute(originalCommand);
    const confirmed = confirmedCopy(vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]!);
    vi.mocked(repository.findByParticipantId).mockReturnValue(confirmed);
    vi.mocked(repository.findByCompetitionId).mockReturnValue([confirmed]);
    vi.mocked(repository.replaceByCompetitionId).mockClear();

    const response = await handler.execute({
      ...originalCommand,
      lanes: [createLaneResultData({ totalScoreX10: 206 })],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining('has a confirmed result that differs')],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('does not delete a confirmed result omitted from replacement Lane data', async () => {
    const initialCommand = {
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 2,
      lanes: [createLaneResultData()],
    };
    await handler.execute(initialCommand);
    const confirmed = confirmedCopy(vi.mocked(repository.replaceByCompetitionId).mock.calls[0]![3][0]!);
    vi.mocked(repository.findByCompetitionId).mockReturnValue([confirmed]);
    vi.mocked(repository.replaceByCompetitionId).mockClear();

    const response = await handler.execute({
      ...initialCommand,
      lanes: [createLaneResultData({ participantId: SECOND_PARTICIPANT_ID })],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining(`Confirmed result for participant ${PARTICIPANT_ID} is missing`)],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });

  it('rejects a publication target with a different competition type', async () => {
    eventType = BP60.id;

    const response = await handler.execute({
      competitionId: COMPETITION_ID,
      competitionTypeId: 'BR60S',
      eventId: EVENT_ID,
      relayNumber: 1,
      lanes: [{ laneId: LANE_ID, assignment: null, score: null, shots: [] }],
    });

    expect(response).toMatchObject({
      savedCount: 0,
      errors: [expect.stringContaining('uses competition type BP60')],
    });
    expect(repository.replaceByCompetitionId).not.toHaveBeenCalled();
  });
});

/** The stored result after RTS confirmation; confirmation changes only its status. */
function confirmedCopy(result: Result): Result {
  return Result.reconstruct({
    id: result.id,
    eventId: result.eventId,
    participantId: result.participantId,
    playerName: result.playerName,
    affiliation: result.affiliation,
    totalScore: result.totalScore,
    seriesScores: [...result.seriesScores],
    shots: [...result.shots],
    relayNumber: result.relayNumber,
    confirmedAt: result.confirmedAt,
    status: 'confirmed',
    sourceCompetitionId: result.sourceCompetitionId,
    familyName: result.familyName,
    sourceLaneId: result.sourceLaneId,
    rankingShots: result.rankingShots,
  });
}
