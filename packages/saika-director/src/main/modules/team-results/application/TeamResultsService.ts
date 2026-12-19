import type { IParticipantRepository } from '@/main/modules/championship';
import type { QualificationResultsReader, QualificationResultProjection } from '@/main/modules/results';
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
          rankingShots: credit?.display.rankingShots ?? [],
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

    const eligible = evaluated.filter((team) => team.eligible).sort((a, b) => this.policy.compare(a, b));
    const ranked = eligible.map((team, index) => {
      const prior = eligible[index - 1];
      const rank =
        prior && this.policy.compare(prior, team) === 0 ? rankedRank(eligible, index, this.policy) : index + 1;
      return toDto(team, rank, hasUnresolvedTie(team, eligible, this.policy));
    });
    return [...ranked, ...evaluated.filter((team) => !team.eligible).map((team) => toDto(team, 0, false))];
  }
}

function rankedRank(teams: readonly EvaluatedTeamResult[], index: number, policy: ITeamResultPolicy): number {
  let first = index;
  while (first > 0 && policy.compare(teams[first - 1]!, teams[index]!) === 0) first -= 1;
  return first + 1;
}

function hasUnresolvedTie(
  team: EvaluatedTeamResult,
  teams: readonly EvaluatedTeamResult[],
  policy: ITeamResultPolicy,
): boolean {
  return teams.some((candidate) => candidate !== team && policy.compare(candidate, team) === 0);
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
