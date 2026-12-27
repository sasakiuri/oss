import { relayQueries } from './relayQueries';
import { ISSF_2026_ARMIX_FINAL } from '@sasakiuri/saika-rules';
import { describe, expect, it } from 'vitest';

import { PublishMqttMixedTeamFinalResultsHandler } from '@/main/modules/results/application/commands/PublishMqttMixedTeamFinalResultsHandler';
import type { IMixedTeamFinalResultRepository, MixedTeamFinalResultRecord } from '@/main/modules/team-results';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';
import type { MixedTeamFinalDecisionDto } from '@/shared/ipc/contracts';
import type { PublishMqttResultLane } from '@/main/modules/results';
import { eventsOf, filingFor } from '../../../../../helpers/eventDefinitions';

const competitionId = '11111111-1111-4111-8111-111111111111';
const eventId = '22222222-2222-4222-8222-222222222222';

class MemoryRepository implements IMixedTeamFinalResultRepository {
  results: MixedTeamFinalResultRecord[] = [];
  replaceByEvent(_eventId: string, results: readonly MixedTeamFinalResultRecord[]): void {
    this.results = [...results];
  }
  findByEvent(): MixedTeamFinalResultRecord[] {
    return this.results;
  }
}

function lane(teamIndex: number, memberIndex: number, shotCount: number): PublishMqttResultLane {
  const laneId = `${teamIndex}${memberIndex}111111-1111-4111-8111-111111111111`;
  const participantId = `participant-${teamIndex}-${memberIndex}`;
  const shots = Array.from({ length: shotCount }, () => 100 + teamIndex);
  const first = shots.slice(0, 15);
  const second = shots.slice(15);
  return {
    laneId,
    assignment: {
      competitionId,
      laneId,
      athlete: {
        id: participantId,
        startNumber: teamIndex * 10 + memberIndex,
        name: `Athlete ${teamIndex}-${memberIndex}`,
        teamId: `team-${teamIndex}`,
        teamName: `Team ${teamIndex}`,
        nationCode: ['USA', 'JPN', 'GER', 'FRA'][teamIndex - 1]!,
        gender: memberIndex === 1 ? 'F' : 'M',
      },
      assignedAt: new Date().toISOString(),
      publishedAt: new Date().toISOString(),
    },
    score: {
      competitionId,
      laneId,
      sessionId: `${teamIndex}${memberIndex}222222-2222-4222-8222-222222222222`,
      totalScoreX10: shots.reduce((sum, shot) => sum + shot, 0),
      totalShotCount: shotCount,
      acc: 'DECIMAL',
      stages: [
        {
          stageIndex: 1,
          stageName: 'First',
          stageTotalX10: first.reduce((sum, shot) => sum + shot, 0),
          series: [
            {
              seriesIndex: 0,
              shots: first,
              seriesTotalX10: first.reduce((sum, shot) => sum + shot, 0),
              isComplete: true,
            },
          ],
        },
        {
          stageIndex: 2,
          stageName: 'Singles',
          stageTotalX10: second.reduce((sum, shot) => sum + shot, 0),
          series: [
            {
              seriesIndex: 0,
              shots: second,
              seriesTotalX10: second.reduce((sum, shot) => sum + shot, 0),
              isComplete: true,
            },
          ],
        },
      ],
      publishedAt: new Date().toISOString(),
    },
    shots: [],
  };
}

function decision(rank: 2 | 3 | 4, teamIndex: number, afterShot: number): MixedTeamFinalDecisionDto {
  const memberLaneIds = ([1, 2] as const).map(
    (memberIndex) => `${teamIndex}${memberIndex}111111-1111-4111-8111-111111111111`,
  ) as [string, string];
  return {
    id: `${rank}3333333-3333-4333-8333-333333333333`,
    competitionId,
    eventId,
    competitionTypeId: 'ARMIX_FINAL',
    afterShot,
    rank,
    selectedTeamId: `team-${teamIndex}`,
    memberLaneIds,
    scoreSnapshot: [],
    tiedTeamIds: [],
    resolution: 'CLEAR_LOWEST',
    resolutionStatement: null,
    officialName: 'Jury',
    ruleReference: 'ISSF 6.18.3.6',
    recordedAt: new Date().toISOString(),
    voided: false,
    commandCompleted: true,
    latestLaneStatuses: Object.fromEntries(memberLaneIds.map((laneId) => [laneId, 'DONE'])) as Record<string, 'DONE'>,
    commandAttempts: [],
  };
}

function teams() {
  const shotCounts = new Map([
    [1, 24],
    [2, 24],
    [3, 21],
    [4, 18],
  ]);
  return [1, 2, 3, 4].flatMap((teamIndex) =>
    [1, 2].map((memberIndex) => lane(teamIndex, memberIndex, shotCounts.get(teamIndex)!)),
  );
}

function teamAssignments(lanes: PublishMqttResultLane[]) {
  return lanes.map((item, index) => ({
    firingPointNumber: index + 1,
    participantId: item.assignment!.athlete!.id,
    playerName: item.assignment!.athlete!.name,
    familyName: item.assignment!.athlete!.name,
    affiliation: item.assignment!.athlete!.nationCode!,
  }));
}

async function publishFourTeams(): Promise<MemoryRepository> {
  const lanes = teams();
  const repository = new MemoryRepository();
  const registry = new CompetitionTypeRegistry();
  registry.register(competitionTypeFromRulePack(ISSF_2026_ARMIX_FINAL));
  const control = {
    findByCompetition: () => [decision(4, 4, 18), decision(3, 3, 21), decision(2, 2, 24)],
  };
  const handler = filingFor(
    eventsOf(registry.get('ARMIX_FINAL')),
    'mixedTeamFinal',
    new PublishMqttMixedTeamFinalResultsHandler(relayQueries(teamAssignments(lanes)), repository, control),
  );

  await expect(
    handler.execute({ competitionId, competitionTypeId: 'ARMIX_FINAL', eventId, relayNumber: 1, lanes }),
  ).resolves.toEqual({ savedCount: 4, errors: [] });
  return repository;
}

describe('PublishMqttMixedTeamFinalResultsHandler', () => {
  it('combines two Lane snapshots per team and takes ranks only from completed decisions', async () => {
    const repository = await publishFourTeams();
    expect(repository.results.map((result) => [result.teamId, result.finalRank, result.eliminatedAtShot])).toEqual(
      expect.arrayContaining([
        ['team-1', 1, null],
        ['team-2', 2, 24],
        ['team-3', 3, 21],
        ['team-4', 4, 18],
      ]),
    );
    expect(repository.results.every((result) => result.members[0]?.gender === 'F')).toBe(true);
    expect(
      repository.results
        .find((result) => result.teamId === 'team-4')
        ?.members.every((member) => member.stage1Shots.length === 15 && member.stage2Shots.length === 3),
    ).toBe(true);
  });

  it('stores the stage totals and the team total in tenths', async () => {
    const repository = await publishFourTeams();

    expect(
      Object.fromEntries(
        repository.results.map((result) => [
          result.teamId,
          [result.stage1Total, result.stage2Total, result.totalScore],
        ]),
      ),
    ).toEqual({
      'team-1': [303, 181.8, 484.8],
      'team-2': [306, 183.6, 489.6],
      'team-3': [309, 123.6, 432.6],
      'team-4': [312, 62.4, 374.4],
    });
  });
});

describe('PublishMqttMixedTeamFinalResultsHandler refusals', () => {
  async function file(lanes: PublishMqttResultLane[], decisions: MixedTeamFinalDecisionDto[]) {
    const registry = new CompetitionTypeRegistry();
    registry.register(competitionTypeFromRulePack(ISSF_2026_ARMIX_FINAL));
    const repository = new MemoryRepository();
    const handler = filingFor(
      eventsOf(registry.get('ARMIX_FINAL')),
      'mixedTeamFinal',
      new PublishMqttMixedTeamFinalResultsHandler(relayQueries(teamAssignments(teams())), repository, {
        findByCompetition: () => decisions,
      }),
    );
    const response = await handler.execute({
      competitionId,
      competitionTypeId: 'ARMIX_FINAL',
      eventId,
      relayNumber: 1,
      lanes,
    });
    return { response, saved: repository.results };
  }
  const placings = () => [decision(4, 4, 18), decision(3, 3, 21), decision(2, 2, 24)];
  const firstLane = teams()[0]!;

  it('requires distinct Lanes even for the two members of the team without a placing decision', async () => {
    const lanes = teams();
    const duplicate = lanes[1]!;
    duplicate.laneId = lanes[0]!.laneId;
    duplicate.assignment!.laneId = duplicate.laneId;
    duplicate.score!.laneId = duplicate.laneId;

    const { response, saved } = await file(lanes, placings());

    expect(response).toEqual({ savedCount: 0, errors: ['Relay contains multiple snapshots for the same Lane'] });
    expect(saved).toEqual([]);
  });

  it.each(['assignment', 'score', 'participant'] as const)(
    'rejects a misplaced member %s before saving a team',
    async (part) => {
      const lanes = teams();
      const last = lanes.at(-1)!;
      const score = last.score!;
      if (part === 'participant') {
        score.sourceAssignment = {
          participantId: firstLane.assignment!.athlete!.id,
          assignedAt: score.publishedAt,
          sessionStartedAt: score.publishedAt,
          registeredSessionId: score.sessionId,
        };
      } else last[part]!.laneId = firstLane.laneId;
      const { response, saved } = await file(lanes, placings());
      const message =
        part === 'participant'
          ? `Original session ${score.sessionId} does not identify participant ${last.assignment!.athlete!.id} for this return`
          : `Source Lane does not match the return for Lane ${last.laneId}`;
      expect(response).toEqual({ savedCount: 0, errors: [message] });
      expect(saved).toEqual([]);
    },
  );

  it.each<[string, () => [PublishMqttResultLane[], MixedTeamFinalDecisionDto[]], string]>([
    [
      'a rank without a completed checkpoint',
      () => [teams(), [decision(4, 4, 18), decision(2, 2, 24)]],
      'Mixed Team Final rank 3 has no completed checkpoint command',
    ],
    [
      'a checkpoint of another event',
      () => [
        teams(),
        [{ ...decision(4, 4, 18), eventId: '99999999-9999-4999-8999-999999999999' }, ...placings().slice(1)],
      ],
      'Mixed Team Final rank 4 checkpoint is linked to another event',
    ],
    [
      'a checkpoint of another competition type',
      () => [teams(), [{ ...decision(4, 4, 18), competitionTypeId: 'APMIX_FINAL' }, ...placings().slice(1)]],
      'Mixed Team Final rank 4 checkpoint uses another competition type',
    ],
    [
      'a checkpoint of another competition',
      () => [teams(), [{ ...decision(4, 4, 18), competitionId: eventId }, ...placings().slice(1)]],
      'Mixed Team Final rank 4 checkpoint belongs to another competition',
    ],
    [
      'two completed commands for the same rank and team',
      () => [teams(), [...placings(), { ...decision(4, 4, 18), id: eventId }]],
      'Mixed Team Final checkpoint history contains duplicate or unexpected ranks',
    ],
    [
      'an unexpected rank',
      () => [teams(), [...placings(), { ...decision(4, 1, 18), rank: 5 as never }]],
      'Mixed Team Final checkpoint history contains duplicate or unexpected ranks',
    ],
    [
      'a checkpoint and both members reporting the wrong shot for the rank',
      () => [
        [...teams().slice(0, 6), lane(4, 1, 21), lane(4, 2, 21)],
        [decision(4, 4, 21), ...placings().slice(1)],
      ],
      'Mixed Team Final rank 4 checkpoint does not match the course of fire',
    ],
    [
      'a team placed twice',
      () => [teams(), [decision(4, 4, 18), decision(3, 4, 21), decision(2, 2, 24)]],
      'Mixed Team Final checkpoint history does not identify each placed team exactly once',
    ],
    [
      'a placed team outside the relay',
      () => [teams(), [decision(4, 5, 18), decision(3, 3, 21), decision(2, 2, 24)]],
      'Mixed Team Final history must leave one winner; found 2',
    ],
    [
      'a Lane without an athlete',
      () => [[{ ...firstLane, assignment: null }, ...teams().slice(1)], placings()],
      `Lane ${firstLane.laneId} has no tournament athlete assigned`,
    ],
    [
      'a Lane without a score of the competition',
      () => [[{ ...firstLane, score: null }, ...teams().slice(1)], placings()],
      `Lane ${firstLane.laneId} has no final score snapshot`,
    ],
    [
      'a Lane of another scoring mode',
      () => [[{ ...firstLane, score: { ...firstLane.score!, acc: 'RING' } }, ...teams().slice(1)], placings()],
      `Lane ${firstLane.laneId} scoring mode does not match the Mixed Team Final`,
    ],
  ])('refuses %s', async (_case, setup, message) => {
    const { response, saved } = await file(...setup());
    expect(response).toEqual({ savedCount: 0, errors: [message] });
    expect(saved).toEqual([]);
  });
});
