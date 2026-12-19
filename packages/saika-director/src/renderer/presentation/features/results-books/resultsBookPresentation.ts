import { RECORD_RESULT_BASES as bases } from '@/shared/ipc/contracts/resultsBooks.contract';
import type {
  ChampionshipOfficialRoleDto,
  RecordResultBasisDto,
  ResultsBookWorkspaceDto,
} from '@/shared/ipc/contracts';

export type EligibleRecordResult = ResultsBookWorkspaceDto['eligibleRecordResults'][number];
export type RecordClaim = ResultsBookWorkspaceDto['recordClaims'][number];
export type RecordEntryType = RecordClaim['entries'][number]['type'];

export {
  CHAMPIONSHIP_OFFICIAL_ROLES as OFFICIAL_ROLES,
  RECORD_CODES,
} from '@/shared/ipc/contracts/resultsBooks.contract';
const BASIS_LABELS: Record<RecordResultBasisDto, string> = {
  QUALIFICATION_OR_ELIMINATION: 'Qualification / Elimination total',
  FINAL: 'Final result',
  RECOGNIZED_NO_FINAL_TOTAL: 'Recognized non-Olympic event total (no Final)',
};
export const RECORD_RESULT_BASES = bases.map((value) => ({ value, label: BASIS_LABELS[value] }));
/** Identifies an eligible result across the Qualification and Final scopes. */
export function recordResultKey(result: EligibleRecordResult): string {
  return `${result.resultScope}:${result.resultId}`;
}

export function recordSubjectLabel(subjectKind: EligibleRecordResult['subjectKind']) {
  if (subjectKind === 'MIXED_TEAM') return 'Mixed Team';
  if (subjectKind === 'TEAM') return 'Team';
  return 'Individual';
}

/** A decimal score as entered, in tenths. */
export function scoreX10(value: string): number {
  return Math.round(Number(value) * 10);
}

export function roleLabel(role: ChampionshipOfficialRoleDto): string {
  return role
    .split('_')
    .map((part) => part[0] + part.slice(1).toLowerCase())
    .join(' ');
}

export function recordBasisLabel(basis: RecordResultBasisDto): string {
  return BASIS_LABELS[basis] ?? basis;
}
