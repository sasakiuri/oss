import type { IParticipantRepository } from '@/main/modules/championship';
import {
  rankWithTies,
  type QualificationResultsReader,
  type QualificationResultProjection,
} from '@/main/modules/results';
import type { TeamResultDto, TeamResultFormatDto } from '@/shared/ipc/contracts';

import {
  IssfTeamResultPolicy,
  type EvaluatedTeamResult,
  type ITeamResultPolicy,
  type TeamResultMemberInput,
} from '../domain/TeamResultPolicy';
import { teamResultRosters } from './teamResultRosters';
import type { IFiledTeamEntrySource, ITeamTieBreakPolicyResolver } from './TeamResultPorts';

export class TeamResultsService {
  constructor(
    private readonly participants: Pick<IParticipantRepository, 'findByEventId'>,
    private readonly filedEntries: IFiledTeamEntrySource,
    private readonly qualificationResults: Pick<QualificationResultsReader, 'getProjectionsByEvent'>,
    private readonly tieBreakPolicies: ITeamTieBreakPolicyResolver,
    private readonly policy: ITeamResultPolicy = new IssfTeamResultPolicy(),
  ) {}

  getQualification(
    eventId: string,
    format: TeamResultFormatDto,
    verified?: readonly QualificationResultProjection[],
  ): TeamResultDto[] {
    const tieBreakPolicy = this.tieBreakPolicies.resolve(eventId);
    const projections = verified ?? this.qualificationResults.getProjectionsByEvent(eventId);
    const officialByParticipant = new Map(projections.map((entry) => [entry.result.participantId, entry]));
    const filedEntries = this.filedEntries.findByEventId(eventId);
    const rosters = teamResultRosters(
      this.participants.findByEventId(eventId),
      this.filedEntries.compositions(eventId),
      filedEntries,
    );
    const evaluated = [...rosters.entries()].map(([teamId, roster]) => {
      const names = new Set(roster.members.map((member) => member.teamName).filter(Boolean));
      const members = roster.members.map((entry): TeamResultMemberInput => {
        const { participantId } = entry;
        const filed = filedEntries.get(participantId);
        const projection = officialByParticipant.get(participantId);
        if (projection && !filed) throw new Error(`Missing filed team entry for result ${projection.result.id}`);
        const credit = filed?.teamId === teamId ? projection : undefined;
        const official = credit?.result;
        return {
          participantId,
          playerName: entry.playerName,
          familyName: entry.familyName,
          nationCode: entry.nationCode,
          gender: entry.gender,
          entryStatus: official?.entryStatus ?? entry.entryStatus,
          totalScore: official?.totalScore ?? null,
          seriesScores: official?.seriesScores ?? [],
          rankingShots:
            credit && credit.display.rankingShots.length === credit.result.evidenceSummary.expectedShots
              ? credit.display.rankingShots
              : [],
          ...(projection &&
            filed &&
            !credit && {
              withheldResult: {
                id: projection.result.id,
                revision: projection.result.revision,
                filedTeamId: filed.teamId,
              },
            }),
          sourceResult: official ? { id: official.id, revision: official.revision } : null,
          teamEntrySource: credit && filed ? filed.source : roster.composition ? 'TEAM_COMPOSITION' : 'CURRENT_ROSTER',
          classificationCode: official?.classificationCode ?? null,
          decisionCount: official?.decisionCount ?? 0,
        };
      });
      const result = this.policy.evaluate(
        { teamId, teamName: [...names][0] ?? teamId, members },
        format,
        tieBreakPolicy,
      );
      if (names.size > 1) {
        return {
          ...result,
          composition: roster.composition,
          eligible: false,
          issues: [...result.issues, 'Team members have inconsistent team names'],
        };
      }
      return { ...result, composition: roster.composition };
    });

    const eligible = evaluated.filter((team) => team.eligible);
    const ordered = rankWithTies(eligible, {
      score: (team) => Math.round(team.totalScore! * 10),
      compare: (left, right) => this.policy.compare(left, right) ?? 0,
      comparisonIssues: (left, right) =>
        this.policy.compare(left, right) === null ? ['Team countback needs review'] : [],
      displayOrder: (left, right) =>
        left.teamName.localeCompare(right.teamName) || left.teamId.localeCompare(right.teamId),
    });
    const ranked = ordered.map(({ item, rank }, index) =>
      toDto(item, rank, ordered[index - 1]?.rank === rank || ordered[index + 1]?.rank === rank),
    );
    return [...ranked, ...evaluated.filter((team) => !team.eligible).map((team) => toDto(team, 0, false))];
  }
}

function toDto(
  team: EvaluatedTeamResult & { composition: TeamResultDto['composition'] },
  rank: number,
  unresolvedTie: boolean,
): TeamResultDto {
  return {
    rank,
    teamId: team.teamId,
    teamName: team.teamName,
    composition: team.composition,
    nationCode: team.nationCode,
    eligible: team.eligible,
    totalScore: team.totalScore,
    issues: team.issues,
    unresolvedTie,
    ruleReferences: 'ISSF 3.3.2.3 / 6.15.5 / 6.18.1.2, 6.18.2.7',
    tieEvidence: {
      innerTens: team.tieEvidence.innerTens,
      seriesTotals: team.tieEvidence.seriesTotals,
      manualReviewRequired: team.tieEvidence.manualReviewRequired,
    },
    members: team.members.map((member) => ({
      participantId: member.participantId,
      ...(member.withheldResult && { withheldResult: member.withheldResult }),
      sourceResult: member.sourceResult,
      teamEntrySource: member.teamEntrySource,
      playerName: member.playerName,
      familyName: member.familyName,
      nationCode: member.nationCode,
      gender: member.gender,
      entryStatus: member.entryStatus,
      totalScore: member.totalScore,
      classificationCode: member.classificationCode,
      decisionCount: member.decisionCount,
    })),
  };
}
