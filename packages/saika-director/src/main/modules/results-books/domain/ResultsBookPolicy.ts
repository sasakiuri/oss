import { withoutReversed } from '@/main/domain/withoutReversed';
import type { ResultScope } from '@/shared/ipc/contracts';
import type {
  ChampionshipOfficialEntry,
  EligibleRecordResult,
  RecordClaim,
  ResultsBookVersion,
} from './ResultsBookModels';
import {
  CHAMPIONSHIP_OFFICIAL_ROLES,
  RECORD_CODES,
  RECORD_RESULT_BASES,
} from '@/shared/ipc/contracts/resultsBooks.contract';

export type ChampionshipOfficialRole = (typeof CHAMPIONSHIP_OFFICIAL_ROLES)[number];

export type RecordCode = (typeof RECORD_CODES)[number];
export type RecordResultBasis = (typeof RECORD_RESULT_BASES)[number];
export type RecordClaimStatus = 'DRAFT' | 'TD_CONFIRMED' | 'SUBMITTED' | 'VERIFIED' | 'REJECTED' | 'VOID';

export interface ActiveChampionshipOfficial {
  readonly appointmentId: string;
  readonly role: ChampionshipOfficialRole;
  readonly officialName: string;
  readonly officialActorId?: string | null;
  readonly organization: string | null;
}

export interface RecordClaimEntryLike {
  readonly type: 'TD_CONFIRMED' | 'SUBMITTED' | 'TECHNICAL_COMMITTEE_VERIFIED' | 'REJECTED' | 'REOPENED' | 'VOID';
}

export function isJuryChair(role: ChampionshipOfficialRole): boolean {
  return role.endsWith('_JURY_CHAIR');
}

export function isResultsBookCertifier(role: ChampionshipOfficialRole): boolean {
  return role === 'TECHNICAL_DELEGATE' || isJuryChair(role);
}

/** Returns the appointments that no later entry revoked. */
export function activeChampionshipOfficials(
  entries: readonly ChampionshipOfficialEntry[],
): ChampionshipOfficialEntry[] {
  return withoutReversed(entries, {
    reverses: (entry) => entry.reversesEntryId || null,
    isActive: (entry) => entry.operation === 'APPOINT',
  });
}

export function requiredResultsBookSigners(
  officials: readonly ActiveChampionshipOfficial[],
): readonly ActiveChampionshipOfficial[] {
  return officials.filter((official) => isResultsBookCertifier(official.role));
}

/** The edition, when it belongs to the championship. */
export function championshipBook(book: ResultsBookVersion | null, championshipId: string): ResultsBookVersion {
  if (!book || book.championshipId !== championshipId) throw new Error('Results Book not found');
  return book;
}

/** True when the edition's signers are exactly the active certifier appointments, with the same linked accounts. */
export function signerAppointmentsCurrent(
  book: Pick<ResultsBookVersion, 'requiredSigners'>,
  certifiers: readonly ChampionshipOfficialEntry[],
): boolean {
  return (
    certifiers.length === book.requiredSigners.length &&
    book.requiredSigners.every((signer) =>
      certifiers.some(
        (entry) =>
          entry.id === signer.appointmentId && (entry.officialActorId ?? null) === (signer.officialActorId ?? null),
      ),
    )
  );
}

export function recordClaimStatus(entries: readonly RecordClaimEntryLike[]): RecordClaimStatus {
  let status: RecordClaimStatus = 'DRAFT';
  for (const entry of entries) {
    if (entry.type === 'TD_CONFIRMED') status = 'TD_CONFIRMED';
    else if (entry.type === 'SUBMITTED') status = 'SUBMITTED';
    else if (entry.type === 'TECHNICAL_COMMITTEE_VERIFIED') status = 'VERIFIED';
    else if (entry.type === 'REJECTED') status = 'REJECTED';
    else if (entry.type === 'REOPENED') status = 'DRAFT';
    else if (entry.type === 'VOID') status = 'VOID';
  }
  return status;
}

/** The verified claims a Results Book lists, and the claims still open: draft, TD confirmed or submitted. */
export function bookRecordClaims(
  claims: readonly RecordClaim[],
  entries: ReadonlyMap<string, readonly RecordClaimEntryLike[]>,
): { verified: RecordClaim[]; unresolved: Array<{ claim: RecordClaim; status: RecordClaimStatus }> } {
  const classified = claims.map((claim) => ({
    claim,
    status: recordClaimStatus(entries.get(claim.id) ?? []),
  }));
  return {
    verified: classified.filter((item) => item.status === 'VERIFIED').map((item) => item.claim),
    unresolved: classified.filter(
      (item) => item.status === 'DRAFT' || item.status === 'TD_CONFIRMED' || item.status === 'SUBMITTED',
    ),
  };
}

export function assertRecordCode(input: {
  code: RecordCode;
  resultScope: ResultScope;
  resultBasis: RecordResultBasis;
  scoreX10: number;
  benchmarkScoreX10: number;
  olympicGamesConfirmed: boolean;
}): void {
  const qualificationCode = ['QWR', 'EQWR', 'QWRJ', 'EQWRJ', 'QOR', 'EQOR'].includes(input.code);
  if (qualificationCode !== (input.resultBasis === 'QUALIFICATION_OR_ELIMINATION')) {
    throw new Error(`${input.code} does not match the selected ISSF record result basis`);
  }
  if (input.resultBasis === 'QUALIFICATION_OR_ELIMINATION' && input.resultScope !== 'QUALIFICATION') {
    throw new Error('Qualification or Elimination record results require a Qualification result source');
  }
  if (input.resultBasis === 'FINAL' && input.resultScope !== 'FINAL') {
    throw new Error('Final record results require a Final result source');
  }
  if (input.resultBasis === 'RECOGNIZED_NO_FINAL_TOTAL') {
    if (input.resultScope !== 'QUALIFICATION') {
      throw new Error('A recognized event total without a Final requires the complete non-Final result source');
    }
    if (!['WR', 'EWR', 'WRJ', 'EWRJ'].includes(input.code)) {
      throw new Error(`${input.code} cannot be used for a recognized non-Olympic event total without a Final`);
    }
  }
  const olympicCode = ['OR', 'EOR', 'QOR', 'EQOR'].includes(input.code);
  if (olympicCode && !input.olympicGamesConfirmed) {
    throw new Error('Olympic record codes require explicit confirmation that this is the Olympic Games');
  }
  const equalled = input.code.startsWith('E');
  if (equalled && input.scoreX10 !== input.benchmarkScoreX10) {
    throw new Error(`${input.code} requires a score equal to the reference record`);
  }
  if (!equalled && input.scoreX10 <= input.benchmarkScoreX10) {
    throw new Error(`${input.code} requires a score exceeding the reference record`);
  }
}

export function recordCandidateKey(result: EligibleRecordResult): string {
  return `${result.eventId}:${result.resultScope}:${result.resultId}`;
}

/** True when both candidates describe the same result with the same recorded facts. */
export function sameRecordCandidate(left: EligibleRecordResult, right: EligibleRecordResult): boolean {
  return (
    left.eventName === right.eventName &&
    left.subjectKind === right.subjectKind &&
    left.subjectId === right.subjectId &&
    left.subjectName === right.subjectName &&
    left.nationCode === right.nationCode &&
    left.entryStatus === right.entryStatus &&
    left.scoreX10 === right.scoreX10 &&
    left.snapshotRevision === right.snapshotRevision &&
    JSON.stringify(left.members ?? []) === JSON.stringify(right.members ?? [])
  );
}

export function currentRecordClaimIds(
  claims: readonly RecordClaim[],
  results: readonly EligibleRecordResult[],
): Set<string> {
  const currentByKey = new Map(results.map((result) => [recordCandidateKey(result), result]));
  const matching = new Set<string>();
  for (const claim of claims) {
    const current = currentByKey.get(recordCandidateKey(claim.source));
    if (current && sameRecordCandidate(current, claim.source)) matching.add(claim.id);
  }
  return matching;
}

export function assertRecordTransition(status: RecordClaimStatus, next: RecordClaimEntryLike['type']): void {
  if (status === 'VOID' || (status === 'VERIFIED' && next !== 'VOID')) {
    throw new Error(`A ${status.toLowerCase()} record claim is final`);
  }
  if (next === 'TD_CONFIRMED' && status !== 'DRAFT') throw new Error('Only a draft claim can be confirmed by a TD');
  if (next === 'SUBMITTED' && status !== 'TD_CONFIRMED')
    throw new Error('TD confirmation is required before submission');
  if (next === 'TECHNICAL_COMMITTEE_VERIFIED' && status !== 'SUBMITTED') {
    throw new Error('Only a submitted record claim can be verified');
  }
  if (next === 'REJECTED' && status !== 'SUBMITTED') throw new Error('Only a submitted record claim can be rejected');
  if (next === 'REOPENED' && status !== 'REJECTED') throw new Error('Only a rejected record claim can be reopened');
}
