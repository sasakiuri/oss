import { relayQueries } from './relayQueries';
import { filingFor } from '../../../../../helpers/eventDefinitions';
import { describe, expect, it, vi } from 'vitest';

import { PublishMqttFinalResultsHandler } from '@/main/modules/results/application/commands/PublishMqttFinalResultsHandler';
import type { FinalResult } from '@/main/modules/results/domain/FinalResult';
import type { IFinalResultRepository } from '@/main/modules/results/domain/IFinalResultRepository';
import type { PublishMqttResultLane } from '@/main/modules/results';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';
import type { FinalControlDecisionDto } from '@/shared/ipc/contracts';

const competitionId = '11111111-1111-4111-8111-111111111111';
const eventId = '22222222-2222-4222-8222-222222222222';
const TOTAL = BR60S_FINAL.resultFormat.totalShots;
const ACC = BR60S_FINAL.scoring.precision === 0 ? 'RING' : 'DECIMAL';
const laneId = (index: number) => `${index}1111111-1111-4111-8111-111111111111`;
// Rank 8 leaves after shot 12, rank 7 after 14 ... rank 2 after 24.
const afterShot = (rank: number) => TOTAL - 2 * (rank - 2);

function lane(index: number, shotCount: number, overrides: Partial<PublishMqttResultLane> = {}): PublishMqttResultLane {
  const shots = Array.from({ length: shotCount }, () => 100);
  return {
    laneId: laneId(index),
    assignment: {
      competitionId,
      laneId: laneId(index),
      athlete: { id: `participant-${index}`, startNumber: index, name: `Athlete ${index}` },
      assignedAt: new Date().toISOString(),
      publishedAt: new Date().toISOString(),
    },
    score: {
      competitionId,
      laneId: laneId(index),
      sessionId: `${index}2222222-2222-4222-8222-222222222222`,
      totalScoreX10: shots.reduce((sum, shot) => sum + shot, 0),
      totalShotCount: shotCount,
      acc: ACC,
      stages: [
        {
          stageIndex: 1,
          stageName: 'Final',
          stageTotalX10: shots.reduce((sum, shot) => sum + shot, 0),
          series: [
            { seriesIndex: 0, shots, seriesTotalX10: shots.reduce((sum, shot) => sum + shot, 0), isComplete: true },
          ],
        },
      ],
      publishedAt: new Date().toISOString(),
    },
    shots: [],
    ...overrides,
  };
}

function decision(
  rank: number,
  index: number,
  overrides: Partial<FinalControlDecisionDto> = {},
): FinalControlDecisionDto {
  return {
    id: `${rank}3333333-3333-4333-8333-333333333333`,
    competitionId,
    eventId,
    competitionTypeId: BR60S_FINAL.id,
    participantCount: 8,
    afterShot: afterShot(rank),
    rank,
    selectedLaneId: laneId(index),
    scoreSnapshot: [],
    tiedLaneIds: [],
    resolution: 'CLEAR_LOWEST',
    resolutionStatement: null,
    officialName: 'Jury',
    ruleReference: 'ISSF 6.17',
    recordedAt: new Date().toISOString(),
    voided: false,
    commandCompleted: true,
    commandAttempts: [],
    ...overrides,
  };
}

/** Lane 1 wins, Lane r is placed r-th after its elimination shot. */
function field(participantCount = 8) {
  const ranks = Array.from({ length: participantCount }, (_, i) => i + 1);
  const lanes = ranks.map((rank) => lane(rank, rank === 1 ? TOTAL : afterShot(rank)));
  const decisions = ranks
    .slice(1)
    .reverse()
    .map((rank) => decision(rank, rank, { participantCount }));
  return { lanes, decisions };
}

async function file(
  setup: { lanes: PublishMqttResultLane[]; decisions: FinalControlDecisionDto[] },
  options: {
    definition?: CompetitionTypeDefinition | undefined;
    competitionTypeId?: string;
    assignments?: number;
  } = {},
) {
  const assignments = setup.lanes.slice(0, options.assignments ?? setup.lanes.length).map((item, index) => ({
    firingPointNumber: index + 1,
    participantId: item.assignment?.athlete?.id ?? `participant-${index + 1}`,
    playerName: `Athlete ${index + 1}`,
    familyName: `Athlete ${index + 1}`,
    affiliation: 'JPN',
  }));
  const saved: FinalResult[] = [];
  const repository = {
    transaction: <T>(work: () => T) => work(),
    deleteByEventId: vi.fn(),
    save: (result: FinalResult) => saved.push(result),
  } satisfies Pick<IFinalResultRepository, 'transaction' | 'deleteByEventId' | 'save'>;
  const definition = 'definition' in options ? options.definition : BR60S_FINAL;
  const handler = filingFor(
    { find: () => definition ?? null },
    'final',
    new PublishMqttFinalResultsHandler(relayQueries(assignments), repository, {
      findByCompetition: () => setup.decisions,
    }),
  );
  const response = await handler.execute({
    competitionId,
    competitionTypeId: options.competitionTypeId ?? definition?.id ?? BR60S_FINAL.id,
    eventId,
    relayNumber: 1,
    lanes: setup.lanes,
  });
  return { response, saved, deleteByEventId: repository.deleteByEventId };
}

describe('PublishMqttFinalResultsHandler', () => {
  it('rejects two athletes reporting the same eliminated Lane even if the rank and shot count match', async () => {
    const setup = field();
    const duplicate = lane(7, afterShot(8));
    duplicate.laneId = laneId(8);
    duplicate.assignment!.laneId = duplicate.laneId;
    duplicate.score!.laneId = duplicate.laneId;
    setup.lanes[6] = duplicate;

    const { response, saved, deleteByEventId } = await file(setup);

    expect(response).toEqual({ savedCount: 0, errors: ['Relay contains multiple snapshots for the same Lane'] });
    expect(deleteByEventId).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it.each(['assignment', 'score'] as const)('refuses another Lane’s %s before filing any ranks', async (part) => {
    const setup = field();
    const last = setup.lanes.at(-1)!;
    last[part]!.laneId = laneId(1);
    const { response, saved } = await file(setup);
    expect(response).toEqual({
      savedCount: 0,
      errors: [`Source Lane does not match the return for Lane ${last.laneId}`],
    });
    expect(saved).toEqual([]);
  });

  it.each(['participant', 'session', 'late assignment', 'late start', 'unregistered'] as const)(
    'refuses conflicting original session evidence (%s)',
    async (conflict) => {
      const setup = field();
      const score = setup.lanes[0]!.score!;
      score.publishedAt = '2026-10-02T12:00:00.000Z';
      const later = '2026-10-02T12:00:01.000Z';
      score.sourceAssignment = {
        participantId: conflict === 'participant' ? 'participant-2' : 'participant-1',
        assignedAt: conflict === 'late assignment' ? later : score.publishedAt,
        sessionStartedAt: conflict === 'late start' ? later : score.publishedAt,
        registeredSessionId:
          conflict === 'unregistered'
            ? undefined
            : conflict === 'session'
              ? setup.lanes[1]!.score!.sessionId
              : score.sessionId,
      };
      const { response, saved } = await file(setup);
      expect(response).toEqual({
        savedCount: 0,
        errors: [`Original session ${score.sessionId} does not identify participant participant-1 for this return`],
      });
      expect(saved).toEqual([]);
    },
  );

  it('allows a registered session assigned at its start and a legacy assignment made before the start', async () => {
    const setup = field();
    const [first, second] = setup.lanes;
    const at = '2026-10-02T12:00:00.000Z';
    for (const entry of [first!, second!]) {
      const score = entry.score!;
      score.publishedAt = at;
      score.sourceAssignment = {
        participantId: entry.assignment!.athlete!.id,
        sessionStartedAt: at,
        assignedAt: entry === first ? at : '2026-10-02T11:59:59.000Z',
        ...(entry === first ? { registeredSessionId: score.sessionId } : {}),
      };
    }
    expect((await file(setup)).response).toEqual({ savedCount: 8, errors: [] });
  });

  it('files each Lane at the rank its completed checkpoint placed it', async () => {
    const { response, saved } = await file(field());
    expect(response).toEqual({ savedCount: 8, errors: [] });
    expect(saved.map((result) => [result.participantId.value, result.finalRank, result.eliminatedAtShot])).toEqual([
      ['participant-1', 1, undefined],
      ...[2, 3, 4, 5, 6, 7, 8].map((rank) => [`participant-${rank}`, rank, afterShot(rank)]),
    ]);
  });

  it.each([2, 3, 4, 5, 6, 7])('uses the remaining BR60S Final checkpoints for %i starters', async (count) => {
    const setup = field(count);
    const { response, saved } = await file(setup);
    expect(response).toEqual({ savedCount: count, errors: [] });
    expect(saved.map((result) => result.finalRank)).toEqual(setup.lanes.map((_, i) => i + 1));
  });

  it.each([1, 9])('refuses an invalid BR60S Final field of size %i', async (count) => {
    const { response, saved, deleteByEventId } = await file(field(count));
    expect(response).toEqual({ savedCount: 0, errors: [expect.stringContaining('Invalid participant count')] });
    expect(deleteByEventId).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  it('ignores voided and unacknowledged decisions and accepts an unlinked checkpoint', async () => {
    const setup = field();
    setup.decisions[0] = decision(8, 8, { eventId: null });
    setup.decisions.push(decision(8, 7, { voided: true }), decision(7, 8, { commandCompleted: false }));
    expect((await file(setup)).response).toEqual({ savedCount: 8, errors: [] });
  });

  it.each<[string, (setup: ReturnType<typeof field>) => void, Parameters<typeof file>[1], string]>([
    [
      'an unknown event',
      () => undefined,
      { definition: undefined, competitionTypeId: BR60S_FINAL.id },
      `Event ${eventId} not found`,
    ],
    [
      'another competition type',
      () => undefined,
      { competitionTypeId: 'OTHER_FINAL' },
      `Event uses ${BR60S_FINAL.id}, but competition uses OTHER_FINAL`,
    ],
    [
      'a missing firing-point assignment',
      () => undefined,
      { assignments: 7 },
      'Final relay has 7 firing-point assignments, but 8 Lane snapshots were supplied',
    ],
    [
      'a rank without a completed checkpoint',
      (setup) => setup.decisions.splice(3, 1),
      {},
      'Final rank 5 has no completed checkpoint command',
    ],
    [
      'a checkpoint of another event',
      (setup) => (setup.decisions[0] = decision(8, 8, { eventId: '99999999-9999-4999-8999-999999999999' })),
      {},
      'Final rank 8 checkpoint is linked to another event',
    ],
    [
      'a checkpoint of another competition',
      (setup) => (setup.decisions[0] = decision(8, 8, { competitionId: eventId })),
      {},
      'Final rank 8 checkpoint belongs to another competition',
    ],
    [
      'a checkpoint of another competition type',
      (setup) => (setup.decisions[0] = decision(8, 8, { competitionTypeId: 'OTHER_FINAL' })),
      {},
      'Final rank 8 checkpoint uses another competition type',
    ],
    [
      'a checkpoint for a different starting field',
      (setup) => (setup.decisions[0] = decision(8, 8, { participantCount: 9 })),
      {},
      'Final checkpoint participant count does not match the starting field',
    ],
    [
      'two completed commands for the same rank and Lane',
      (setup) => setup.decisions.push(decision(8, 8, { id: eventId })),
      {},
      'Final checkpoint history contains duplicate or unexpected ranks',
    ],
    [
      'an extra rank shadowed by another decision for the same Lane',
      (setup) => setup.decisions.unshift(decision(9, 8)),
      {},
      'Final checkpoint history contains duplicate or unexpected ranks',
    ],
    [
      'a Lane placed twice',
      (setup) => (setup.decisions[0] = decision(8, 7)),
      {},
      'Final checkpoint history does not identify each eliminated Lane exactly once',
    ],
    [
      'a placed Lane outside the relay',
      (setup) => (setup.decisions[0] = decision(8, 9)),
      {},
      'Final history must leave one winner; found 2',
    ],
    [
      'a Lane without an athlete',
      (setup) => (setup.lanes[0] = lane(1, TOTAL, { assignment: null })),
      {},
      `Lane ${laneId(1)} has no tournament athlete assigned`,
    ],
    [
      'a Lane without a score of the competition',
      (setup) => (setup.lanes[0] = lane(1, TOTAL, { score: null })),
      {},
      `Lane ${laneId(1)} has no final score snapshot`,
    ],
    [
      'a Lane of another scoring mode',
      (setup) =>
        (setup.lanes[0] = lane(1, TOTAL, {
          score: { ...lane(1, TOTAL).score!, acc: ACC === 'RING' ? 'DECIMAL' : 'RING' },
        })),
      {},
      `Lane ${laneId(1)} scoring mode does not match ${BR60S_FINAL.id}`,
    ],
    [
      'a completed checkpoint and Lane return that agree on the wrong shot for the rank',
      (setup) => {
        setup.decisions[0] = decision(8, 8, { afterShot: 14 });
        setup.lanes[7] = lane(8, 14);
      },
      {},
      'Final rank 8 checkpoint does not match the course of fire',
    ],
    [
      'a Lane with too few shots for its rank',
      (setup) => (setup.lanes[7] = lane(8, afterShot(8) - 1)),
      {},
      `Lane ${laneId(8)} has ${afterShot(8) - 1} shots; rank 8 requires ${afterShot(8)}`,
    ],
  ])('refuses %s', async (_case, change, options, message) => {
    const setup = field();
    change(setup);
    const { response, saved, deleteByEventId } = await file(setup, options);
    expect(response).toEqual({ savedCount: 0, errors: [message] });
    expect(deleteByEventId).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
  });
});
