import { teamEntryIssues } from '@/shared/teamEntryIssues';
import type { ParticipantEntryStatus, ParticipantGender } from '@/main/modules/championship';
import type { RankingShotEvidence } from '@/shared/competitionTypes';
import { TEAM_RESULT_FORMATS } from '@/shared/ipc/contracts/teamResults.contract';

export type TeamResultFormat = (typeof TEAM_RESULT_FORMATS)[number];
export const TEAM_TIE_BREAK_POLICIES = ['ISSF_FULL_RING', 'ISSF_DECIMAL_RIFLE'] as const;
export type TeamTieBreakPolicy = (typeof TEAM_TIE_BREAK_POLICIES)[number];

export interface TeamResultMemberInput {
  participantId: string;
  teamEntrySource: 'CURRENT_ROSTER' | 'FIRST_RESULT' | 'MIGRATED_ROSTER' | 'TEAM_COMPOSITION';
  withheldResult?: { id: string; revision: string; filedTeamId: string | null };
  sourceResult: { readonly id: string; readonly revision: string } | null;
  playerName: string;
  familyName: string;
  nationCode: string | null;
  gender: ParticipantGender;
  entryStatus: ParticipantEntryStatus;
  totalScore: number | null;
  seriesScores: readonly number[];
  rankingShots: readonly RankingShotEvidence[];
  classificationCode: string | null;
  decisionCount: number;
}

export interface TeamResultCandidateInput {
  teamId: string;
  teamName: string;
  members: readonly TeamResultMemberInput[];
}

export interface TeamTieEvidence {
  innerTens: number | null;
  seriesTotals: number[];
  ringShotTotals: number[];
  innerTenByShot: Array<number | null>;
  decimalShotTotals: Array<number | null>;
  manualReviewRequired: boolean;
}

export interface EvaluatedTeamResult {
  teamId: string;
  teamName: string;
  nationCode: string | null;
  eligible: boolean;
  totalScore: number | null;
  issues: string[];
  members: readonly TeamResultMemberInput[];
  tieBreakPolicy: TeamTieBreakPolicy;
  tieEvidence: TeamTieEvidence;
}

export interface ITeamResultPolicy {
  evaluate(
    input: TeamResultCandidateInput,
    format: TeamResultFormat,
    tieBreakPolicy: TeamTieBreakPolicy,
  ): EvaluatedTeamResult;
  /** Null marks insufficient evidence. Zero means the available criteria leave the teams tied. */
  compare(left: EvaluatedTeamResult, right: EvaluatedTeamResult): number | null;
}

/** Pure ISSF team composition and tie-breaking policy (3.3.2.3, 6.15.5, 6.18). */
export class IssfTeamResultPolicy implements ITeamResultPolicy {
  evaluate(
    input: TeamResultCandidateInput,
    format: TeamResultFormat,
    tieBreakPolicy: TeamTieBreakPolicy,
  ): EvaluatedTeamResult {
    const expectedMembers = format === 'MIXED_PAIR' ? 2 : 3;
    const issues = teamEntryIssues(input.members, format);
    if (input.members.some((member) => member.totalScore === null || member.classificationCode !== null)) {
      issues.push('Every team member must have a classifiable qualification result');
    }
    const nations = [...new Set(input.members.map((member) => member.nationCode).filter(Boolean))];
    const tieEvidence = aggregateTieEvidence(input.members);
    const scores = input.members.map((member) => member.totalScore);
    return {
      teamId: input.teamId,
      teamName: input.teamName,
      nationCode: nations.length === 1 ? nations[0]! : null,
      eligible: issues.length === 0,
      totalScore:
        scores.length === expectedMembers && scores.every((score) => score !== null)
          ? scores.reduce((sum, score) => sum + score, 0)
          : null,
      issues,
      members: input.members,
      tieBreakPolicy,
      tieEvidence,
    };
  }

  compare(left: EvaluatedTeamResult, right: EvaluatedTeamResult): number | null {
    if (left.tieBreakPolicy !== right.tieBreakPolicy) {
      throw new Error('Team results using different tie-break policies cannot be compared');
    }
    if (left.totalScore === null || right.totalScore === null) {
      throw new Error('Incomplete team results cannot be ranked');
    }
    const totalOrder = scoreOrder(left.totalScore, right.totalScore);
    if (totalOrder !== 0) return totalOrder;
    const leftEvidence = left.tieEvidence;
    const rightEvidence = right.tieEvidence;
    if (left.tieBreakPolicy === 'ISSF_FULL_RING') {
      if (leftEvidence.innerTens === null || rightEvidence.innerTens === null) return null;
      if (leftEvidence.innerTens !== rightEvidence.innerTens) return rightEvidence.innerTens - leftEvidence.innerTens;
    }
    const members = [...left.members, ...right.members];
    if (members.some((member) => member.seriesScores.length !== leftEvidence.seriesTotals.length)) return null;
    const seriesOrder = compareSeries(leftEvidence, rightEvidence);
    if (seriesOrder !== 0) return seriesOrder;
    if (leftEvidence.manualReviewRequired || rightEvidence.manualReviewRequired) return null;
    const shotCount = leftEvidence.ringShotTotals.length;
    if (!shotCount || members.some((member) => member.rankingShots.length !== shotCount)) return null;
    if (left.tieBreakPolicy === 'ISSF_DECIMAL_RIFLE') {
      return compareNullableBackward(leftEvidence.decimalShotTotals, rightEvidence.decimalShotTotals);
    }
    for (
      let index = Math.max(leftEvidence.ringShotTotals.length, rightEvidence.ringShotTotals.length) - 1;
      index >= 0;
      index -= 1
    ) {
      const ringDifference = (rightEvidence.ringShotTotals[index] ?? 0) - (leftEvidence.ringShotTotals[index] ?? 0);
      if (ringDifference !== 0) return ringDifference;
      const leftInner = leftEvidence.innerTenByShot[index];
      const rightInner = rightEvidence.innerTenByShot[index];
      if (
        leftInner !== null &&
        leftInner !== undefined &&
        rightInner !== null &&
        rightInner !== undefined &&
        leftInner !== rightInner
      ) {
        return rightInner - leftInner;
      }
    }
    return compareNullableBackward(leftEvidence.decimalShotTotals, rightEvidence.decimalShotTotals);
  }
}

function aggregateTieEvidence(members: readonly TeamResultMemberInput[]): TeamTieEvidence {
  const maxSeries = Math.max(0, ...members.map((member) => member.seriesScores.length));
  const seriesTotals = Array.from({ length: maxSeries }, (_, index) =>
    members.reduce((sum, member) => sum + (member.seriesScores[index] ?? 0), 0),
  );
  const maxShots = Math.max(0, ...members.map((member) => member.rankingShots.length));
  const allInnerTensKnown = members.every(
    (member) =>
      member.rankingShots.length === maxShots &&
      maxShots > 0 &&
      member.rankingShots.every((shot) => shot.innerTen !== null),
  );
  const innerTenByShot = Array.from({ length: maxShots }, (_, index) => {
    const values = members.map((member) => member.rankingShots[index]?.innerTen);
    return values.every((value) => value !== null && value !== undefined) ? values.filter(Boolean).length : null;
  });
  const decimalShotTotals = Array.from({ length: maxShots }, (_, index) => {
    const values = members.map((member) => member.rankingShots[index]?.decimalScore);
    return values.every((value) => value !== null && value !== undefined)
      ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
      : null;
  });
  const ringShotTotals = Array.from({ length: maxShots }, (_, index) =>
    members.reduce((sum, member) => sum + (member.rankingShots[index]?.ringScore ?? 0), 0),
  );
  return {
    innerTens: allInnerTensKnown ? innerTenByShot.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null,
    seriesTotals,
    ringShotTotals,
    innerTenByShot,
    decimalShotTotals,
    manualReviewRequired: members.some((member) => member.decisionCount > 0),
  };
}

/** Compare in tenths without changing the recorded totals or the evidence used by verification. */
function scoreOrder(left: number, right: number): number {
  return Math.round(right * 10) - Math.round(left * 10);
}

/** ISSF 6.15.1(b) uses ten shots, including two consecutive five-shot series at 25 m. */
function compareSeries(left: TeamTieEvidence, right: TeamTieEvidence): number {
  const count = Math.max(left.seriesTotals.length, right.seriesTotals.length);
  const shots = Math.max(left.ringShotTotals.length, right.ringShotTotals.length);
  const ratio = (10 * count) / shots;
  const block = shots >= 10 && Number.isInteger(ratio) && ratio >= 1 ? ratio : 1;
  for (let end = count; end > 0; end -= block) {
    let difference = 0;
    for (let index = Math.max(0, end - block); index < end; index++) {
      difference += scoreOrder(left.seriesTotals[index] ?? 0, right.seriesTotals[index] ?? 0);
    }
    if (difference !== 0) return difference;
  }
  return 0;
}

function compareNullableBackward(left: readonly (number | null)[], right: readonly (number | null)[]): number | null {
  for (let index = Math.max(left.length, right.length) - 1; index >= 0; index -= 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    if (leftValue === null || leftValue === undefined || rightValue === null || rightValue === undefined) return null;
    const difference = scoreOrder(leftValue, rightValue);
    if (difference !== 0) return difference;
  }
  return 0;
}
