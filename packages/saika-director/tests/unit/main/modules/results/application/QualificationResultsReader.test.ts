import { describe, expect, it, vi } from 'vitest';

import { TeamResultsService } from '@/main/modules/team-results/application/TeamResultsService';
import { EventId, Participant, ParticipantId } from '@/main/modules/championship';
import type { IResultScoreCorrectionSource, ResultClassificationOverlay } from '@/main/modules/results';
import {
  filedResultUnitIssues,
  FILED_RESULT_UNIT_ISSUE,
} from '@/main/modules/results/application/ResultScoreCorrectionSource';
import { QualificationResultsReader } from '@/main/modules/results/application/QualificationResultsReader';
import { Result } from '@/main/modules/results/domain/Result';
import { ResultId } from '@/main/modules/results/domain/ResultId';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes/CompetitionTypeRegistry';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { IssfStandardStrategy } from '@/shared/competitionTypes/strategies/IssfStandardStrategy';
import { eventsOf } from '../../../../../helpers/eventDefinitions';
import {
  noQualificationScoreOverlays,
  noResultClassificationOverlays,
  noResultScoreCorrections,
} from '../../../../../helpers/resultCollaborators';

describe('QualificationResultsReader', () => {
  it('accepts totals obtained by adding filed decimals and holds off-unit entries, series and grand totals', () => {
    const entries = Array<number>(60).fill(9.9);
    const subtotal = entries.slice(0, 10).reduce((sum, value) => sum + value, 0);
    const subtotals = Array<number>(6).fill(subtotal);
    const sum = subtotals.reduce((sum, value) => sum + value, 0);
    const issues = (values: number[], series: number[], total: number) =>
      filedResultUnitIssues(
        Result.create({
          id: ResultId.create('11111111-1111-4111-8111-111111111111'),
          eventId: EventId.create('22222222-2222-4222-8222-222222222222'),
          participantId: ParticipantId.create('33333333-3333-4333-8333-333333333333'),
          playerName: 'Clerk sample',
          affiliation: '',
          totalScore: total,
          seriesScores: series,
          shots: values,
          relayNumber: 1,
          status: 'confirmed',
          format: BR60S.resultFormat,
        }),
        BR60S,
      );
    expect(subtotal).not.toBe(99);
    expect(issues(entries, subtotals, sum)).toEqual([]);
    expect(issues(entries, [99.00000001, ...subtotals.slice(1)], sum)).toEqual([FILED_RESULT_UNIT_ISSUE]);
    expect(issues(entries, subtotals, sum + 0.00000001)).toEqual([FILED_RESULT_UNIT_ISSUE]);
    expect(issues([11, ...entries.slice(1)], subtotals, sum)).toEqual([FILED_RESULT_UNIT_ISSUE]);
  });

  it('checks each older series against its own shots, allowing only the exact sum for off-unit totals', () => {
    const shots = [9.9, 9.9, 9.9, 9.7, 9.9, 9.8];
    const first = shots.slice(0, 3).reduce((sum, value) => sum + value, 0);
    const second = shots.slice(3).reduce((sum, value) => sum + value, 0);
    const issues = (seriesScores: number[]) =>
      filedResultUnitIssues(
        Result.reconstruct({
          id: ResultId.create('11111111-1111-4111-8111-111111111111'),
          eventId: EventId.create('22222222-2222-4222-8222-222222222222'),
          participantId: ParticipantId.create('33333333-3333-4333-8333-333333333333'),
          playerName: 'Legacy',
          affiliation: '',
          relayNumber: 1,
          status: 'confirmed',
          confirmedAt: new Date(0),
          totalScore: first + second,
          seriesScores,
          shots,
        }),
        BR60S,
      );
    expect(first).not.toBe(29.7);
    expect(issues([first, second])).toEqual([]);
    expect(issues([second, first])).toEqual([FILED_RESULT_UNIT_ISSUE]);
    expect(issues([first + 0.00000001, second])).toEqual([FILED_RESULT_UNIT_ISSUE]);
  });

  it('ranks a held result and reports its conflicts from the filed shots before correction', () => {
    const eventId = EventId.create(crypto.randomUUID());
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(BR60S);
    const row = (score: number) =>
      Result.create({
        id: ResultId.create(crypto.randomUUID()),
        eventId,
        participantId: ParticipantId.create(crypto.randomUUID()),
        playerName: 'Athlete',
        affiliation: 'Team',
        relayNumber: 1,
        totalScore: score,
        seriesScores: [score],
        shots: [score],
        rankingShots: [
          { ringScore: 9, decimalScore: score, innerTen: false, shotId: 'filed', seriesIndex: 0, scoreConflict: true },
        ],
      });
    const held = row(9.96);
    const valid = row(9.9);
    const rows = [held, valid];
    const reader = new QualificationResultsReader(
      eventsOf(BR60S),
      { findByEventId: () => rows, findByEventIdAndRelay: () => rows },
      { findByEventId: () => [] },
      registry,
      {
        findByEventId: () =>
          rows.map((item) =>
            Participant.create(item.participantId, eventId, item.playerName, item.affiliation, null, 0),
          ),
      },
      noResultClassificationOverlays,
      noQualificationScoreOverlays,
      {
        project: (basis) => {
          const original = noResultScoreCorrections.project(basis);
          if (basis.resultId !== held.id.value) return original;
          return {
            ...original,
            ids: ['correction'],
            revision: 'changed',
            shots: basis.shots.map((entry, index) =>
              index === 0
                ? {
                    scoreX10: 90,
                    ranking: { ...entry.ranking, shotId: null, scoreConflict: false },
                  }
                : entry,
            ),
          };
        },
      },
    );

    const projections = reader.getProjectionsByEvent(eventId.value);
    const { result, display } = projections.find((item) => item.result.id === held.id.value)!;
    expect(result).toMatchObject({
      rank: 1,
      totalScore: 9.96,
      scoreAdjustment: 0,
      evidenceSummary: { linkedShots: 1, scoreConflicts: 1 },
    });
    expect(result.projectionIssues).toContain(FILED_RESULT_UNIT_ISSUE);
    expect(result.projectionIssues).toContain('1 shot have conflicting EST and independently calculated values');
    expect(display.shots[0]).toEqual({ score: 9.96, sourceShotId: 'filed', sourceShotIndex: 0, corrected: false });
  });

  it('adds evidence coverage and changes the revision when append-only decision history changes', async () => {
    const shots = Array.from({ length: 60 }, () => 10.2);
    const rankingShots = shots.map((score, index) => ({
      ringScore: 10,
      decimalScore: score,
      innerTen: index % 2 === 0,
      shotId: `shot-${index}`,
      seriesIndex: Math.floor(index / 10),
    }));
    const result = Result.create({
      id: ResultId.create('11111111-1111-4111-8111-111111111111'),
      eventId: EventId.create('22222222-2222-4222-8222-222222222222'),
      participantId: ParticipantId.create('33333333-3333-4333-8333-333333333333'),
      playerName: 'Alex Athlete',
      affiliation: 'Team',
      totalScore: 612,
      seriesScores: Array.from({ length: 6 }, () => 102),
      shots,
      relayNumber: 1,
      status: 'confirmed',
      format: BR60S.resultFormat,
      sourceCompetitionId: '44444444-4444-4444-8444-444444444444',
      familyName: 'Athlete',
      sourceLaneId: '55555555-5555-4555-8555-555555555555',
      rankingShots,
    });
    const history: ScoringDecision[] = [];
    const resultRepository = {
      findByEventId: vi.fn(() => [result]),
      findByEventIdAndRelay: vi.fn(() => [result]),
    };
    const decisionRepository = {
      findByEventId: vi.fn(() => [...history]),
    };
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(BR60S);
    const overlays: ResultClassificationOverlay[] = [];
    let correction: IResultScoreCorrectionSource['project'] = (basis) => ({
      shots: basis.shots,
      shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: false })),
      revision: '',
      ids: [],
      remarks: [],
      issues: [],
    });
    const entrants = {
      findByEventId: () => [
        Participant.create(
          result.participantId,
          result.eventId,
          result.playerName,
          result.affiliation,
          null,
          0,
          result.familyName,
          {
            teamId: 'club',
            teamName: 'Club',
            nationCode: 'JPN',
            gender: 'F',
          },
        ),
      ],
    };
    const reader = new QualificationResultsReader(
      eventsOf(BR60S),
      resultRepository,
      decisionRepository,
      registry,
      entrants,
      {
        findByEventId: () => [...overlays],
      },
      noQualificationScoreOverlays,
      { project: (basis) => correction(basis) },
    );

    const before = (await reader.getByEvent(result.eventId.value))[0]!;
    expect(before).toMatchObject({
      participantId: result.participantId.value,
      familyName: 'Athlete',
      evidenceSummary: {
        expectedShots: 60,
        linkedShots: 60,
        independentDecimalShots: 60,
        innerTenClassifiedShots: 60,
      },
      decisionCount: 0,
    });
    expect(before.revision).toMatch(/^[a-f0-9]{64}$/);

    history.push(
      ScoringDecision.create({
        eventId: result.eventId.value,
        participantId: result.participantId.value,
        relayNumber: 1,
        resultScope: 'QUALIFICATION',
        resultIdAtDecision: result.id.value,
        sourceCompetitionId: result.sourceCompetitionId,
        type: 'WARNING',
        applicationPolicy: 'NONE',
        ruleReference: '6.12.6.2 a',
        publicRemark: 'Warning recorded',
        officialName: 'Jury A',
      }),
    );

    const after = (await reader.getByRelay(result.eventId.value, 1))[0]!;
    expect(after.decisionCount).toBe(1);
    expect(after.revision).not.toBe(before.revision);

    overlays.push({
      participantId: result.participantId.value,
      classificationCode: 'DQB',
      decisionIds: ['championship-sanction-1'],
      publicRemarks: ['DQB — championship sanction'],
    });
    const classified = (await reader.getByEvent(result.eventId.value))[0]!;
    expect(classified).toMatchObject({ rank: 0, totalScore: 0, classificationCode: 'DQB', decisionCount: 2 });
    expect(classified.remarks).toContain('DQB — championship sanction');
    expect(classified.revision).not.toBe(after.revision);

    overlays.length = 0;
    correction = (basis) => ({
      shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: sourceShotIndex === 0 })),
      shots: basis.shots.map((shot, index) =>
        index === 0
          ? {
              scoreX10: 109,
              ranking: { ...shot.ranking, decimalScore: 10.9, innerTen: false },
            }
          : shot,
      ),
      revision: 'correction-v1',
      ids: ['restoration'],
      remarks: ['Jury score correction applied'],
      issues: [],
    });
    const corrected = (await reader.getByEvent(result.eventId.value))[0]!;
    expect(corrected).toMatchObject({
      baseTotalScore: 612,
      totalScore: 612.7,
      seriesScores: [102.7, 102, 102, 102, 102, 102],
      decisionCount: 2,
    });
    const filedEntries = new Map([
      [
        result.participantId.value,
        {
          ...entrants.findByEventId()[0]!.officialEntry,
          teamId: 'original-club',
          source: 'FIRST_RESULT' as const,
        },
      ],
    ]);
    const teams = new TeamResultsService(
      entrants,
      {
        findByEventId: () => filedEntries,
        compositions: () => [
          {
            teamId: 'original-club',
            revision: 1,
            source: 'FIRST_TEAM_RESULT',
            sourceResultId: result.id.value,
            recordedAt: result.confirmedAt.toISOString(),
            members: [
              {
                participantId: result.participantId.value,
                playerName: result.playerName,
                familyName: result.familyName,
                ...entrants.findByEventId()[0]!.officialEntry,
              },
            ],
          },
        ],
      },
      reader,
      {
        resolve: () => 'ISSF_FULL_RING',
      },
    );
    const [team] = await teams.getQualification(result.eventId.value, 'THREE_MEMBER');
    const projections = reader.getProjectionsByEvent(result.eventId.value);
    const read = vi.spyOn(reader, 'getProjectionsByEvent');
    expect(teams.getQualification(result.eventId.value, 'THREE_MEMBER', projections)[0]).toEqual(team);
    expect(read).not.toHaveBeenCalled();
    expect(team?.teamId).toBe('original-club');
    expect(team?.tieEvidence.innerTens).toBe(29);
    expect(team?.members[0]).toMatchObject({
      totalScore: corrected.totalScore,
      sourceResult: { id: corrected.id, revision: corrected.revision },
    });
    expect(result.rankingShots[0]?.innerTen).toBe(true);
    expect(corrected.revision).not.toBe(after.revision);
    expect(result.shots[0]).toBe(10.2);
    expect(result.totalScore).toBe(612);
    correction = (basis) => ({
      shots: basis.shots,
      shotOrigins: basis.shots.map((_, sourceShotIndex) => ({ sourceShotIndex, corrected: false })),
      revision: 'correction-v1',
      ids: ['restoration'],
      remarks: [],
      issues: ['Jury evidence changed'],
    });
    const staleCorrection = (await reader.getByEvent(result.eventId.value))[0]!;
    expect(staleCorrection.totalScore).toBe(612);
    expect(staleCorrection.projectionIssues).toContain('Jury evidence changed');
    expect(staleCorrection.revision).not.toBe(corrected.revision);
  });
});
