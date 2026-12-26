import type { IEventDefinitionReader } from '@/main/modules/championship';
import { PLACEMENT_REVIEW_ISSUE, type FinalResultsReader } from '@/main/modules/results';
import type { IMixedTeamFinalResultRepository, MixedTeamFinalResultRecord } from '@/main/modules/team-results';
import { resultKindOf } from '@/shared/competitionTypes';
import type { FinalRankedResultDto } from '@/shared/ipc/contracts';

import type {
  IResultVerificationSource,
  ResultVerificationSourceSnapshot,
  VerifiableResult,
} from '../application/ResultVerificationSource';
import { sha256Json } from '@/main/domain/sha256Json';

/** Individual and Mixed Team Final results adapted to the common verification workflow. */
export class FinalResultVerificationSource implements IResultVerificationSource {
  readonly resultScope = 'FINAL' as const;

  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'get'>,
    private readonly individualResults: Pick<FinalResultsReader, 'projectSnapshot'>,
    private readonly mixedTeamResults: Pick<IMixedTeamFinalResultRepository, 'findByEvent'>,
  ) {}

  load(eventId: string): ResultVerificationSourceSnapshot {
    const definition = this.events.get(eventId);
    const policy = definition.resultVerification ?? { topIndividualResults: 0, topTeamResults: 0 };
    const { snapshot: individualSnapshot, display } = this.individualResults.projectSnapshot(eventId);
    const mixedResults = this.mixedTeamResults.findByEvent(eventId);
    if (individualSnapshot.results.length > 0 && mixedResults.length > 0) {
      throw new Error('An event cannot publish both individual and Mixed Team Final result sets');
    }

    const kind = resultKindOf(definition);
    const isMixed = kind.unit === 'MIXED_TEAM';
    const results = isMixed ? mixedResults.map(toMixedTeamResult) : individualSnapshot.results.map(toIndividualResult);
    const configuredChecks = isMixed ? policy.topTeamResults : policy.topIndividualResults;
    const issues: string[] = [];
    if (kind.scope !== 'FINAL') issues.push('The event is not configured as a Final');
    if (isMixed && individualSnapshot.results.length > 0) {
      issues.push('Individual Final results are present for a Mixed Team event');
    }
    // Unranked finalists have no individual check to report their outstanding issues.
    if (!isMixed) {
      const unrankedIssues = new Set<string>();
      for (const row of individualSnapshot.results) {
        if (row.rank !== 0 && row.classificationCode === null) continue;
        if (row.placementReviewRequired) unrankedIssues.add(PLACEMENT_REVIEW_ISSUE);
        for (const issue of row.projectionIssues) unrankedIssues.add(issue);
      }
      issues.push(...unrankedIssues);
    }
    if (!isMixed && mixedResults.length > 0) {
      issues.push('Mixed Team Final results are present for an individual event');
    }

    return {
      eventId,
      resultScope: this.resultScope,
      projections: { qualification: [], display },
      // Mixed Team aggregates are directly checked as result-list items by this source.
      configuredIndividualChecks: configuredChecks,
      configuredTeamChecks: 0,
      teamVerificationSupported: true,
      requiredTeamChecks: 0,
      checkedTeamResults: 0,
      teamVerificationRunId: null,
      teamSnapshotRevision: null,
      sourceRevision: isMixed ? calculateMixedRevision(eventId, mixedResults) : individualSnapshot.scoringRevision,
      results,
      issues,
    };
  }
}

function toIndividualResult(result: FinalRankedResultDto): VerifiableResult {
  const shotCount = result.stage1Shots.length + result.stage2Shots.length;
  return {
    resultId: result.id,
    shotScores: [...result.stage1Shots, ...result.stage2Shots],
    seriesScores: result.seriesScores,
    participantId: result.participantId,
    subjectKind: 'INDIVIDUAL',
    subjectId: result.participantId,
    revision: result.scoringRevision,
    rank: result.rank,
    entryStatus: null,
    playerName: result.playerName,
    affiliation: result.affiliation,
    relayNumber: null,
    totalScore: result.totalScore,
    classificationCode: result.classificationCode,
    decisionCount: result.decisionCount,
    projectionIssues: result.projectionIssues,
    status: result.status === 'in_progress' ? 'published' : 'confirmed',
    evidenceSummary: emptyEvidence(shotCount),
  };
}

function toMixedTeamResult(result: MixedTeamFinalResultRecord): VerifiableResult {
  const shotCount = result.members.reduce(
    (sum, member) => sum + member.stage1Shots.length + member.stage2Shots.length,
    0,
  );
  return {
    resultId: result.id,
    participantId: `TEAM:${result.teamId}`,
    subjectKind: 'MIXED_TEAM',
    subjectId: result.teamId,
    revision: calculateMixedResultRevision(result),
    rank: result.finalRank,
    entryStatus: null,
    playerName: result.teamName,
    affiliation: result.nationCode,
    relayNumber: null,
    totalScore: result.totalScore,
    classificationCode: null,
    decisionCount: 0,
    projectionIssues: [],
    status: 'confirmed',
    evidenceSummary: emptyEvidence(shotCount),
  };
}

function emptyEvidence(expectedShots: number) {
  return {
    expectedShots,
    linkedShots: 0,
    independentDecimalShots: 0,
    innerTenClassifiedShots: 0,
    scoreConflicts: 0,
  };
}

function calculateMixedResultRevision(result: MixedTeamFinalResultRecord): string {
  return sha256Json({
    id: result.id,
    teamId: result.teamId,
    teamName: result.teamName,
    nationCode: result.nationCode,
    members: result.members,
    totalScore: result.totalScore,
    finalRank: result.finalRank,
    eliminatedAtShot: result.eliminatedAtShot,
    shootoffId: result.shootoffId,
    remarks: result.remarks,
  });
}

function calculateMixedRevision(eventId: string, results: readonly MixedTeamFinalResultRecord[]): string {
  return sha256Json({
    eventId,
    results: results.map((result) => ({ id: result.id, revision: calculateMixedResultRevision(result) })),
  });
}
