// SPDX-License-Identifier: MIT
import { optionalText, requiredText, validDate } from '@/main/domain/guards';
import type { ResultScope } from '@/shared/ipc/contracts';

import type { ChampionshipOfficials } from './ChampionshipOfficials';
import type { IRecordClaimRepository } from '../domain/IRecordClaimRepository';
import type { IResultsBookSource, RecordClaim, RecordClaimEntry } from '../domain/ResultsBookModels';
import {
  assertRecordCode,
  assertRecordTransition,
  bookRecordClaims,
  recordClaimStatus,
  type RecordCode,
  type RecordResultBasis,
} from '../domain/ResultsBookPolicy';

/** Records claims of new and equalled records on Official results and the steps of their verification. */
export class RecordClaimService {
  constructor(
    private readonly repository: IRecordClaimRepository,
    private readonly officials: Pick<ChampionshipOfficials, 'active'>,
    private readonly source: Pick<IResultsBookSource, 'eligibleRecordResults'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The championship's claims and the entries recorded on each. */
  list(championshipId: string): { claims: RecordClaim[]; entries: Map<string, RecordClaimEntry[]> } {
    const claims = this.repository.findRecordClaims(championshipId);
    return { claims, entries: this.repository.findRecordClaimEntries(claims.map((claim) => claim.id)) };
  }

  /** The verified claims a Results Book lists and the open claims that block its certification. */
  forBook(championshipId: string) {
    const { claims, entries } = this.list(championshipId);
    return bookRecordClaims(claims, entries);
  }

  create(input: {
    championshipId: string;
    resultId: string;
    resultScope: ResultScope;
    code: RecordCode;
    resultBasis: RecordResultBasis;
    benchmarkScoreX10: number;
    olympicGamesConfirmed: boolean;
    claimedBy: string;
    achievedAt: string;
  }): void {
    const source = this.source
      .eligibleRecordResults(input.championshipId)
      .find((result) => result.resultId === input.resultId && result.resultScope === input.resultScope);
    if (!source) throw new Error('The selected result is not an officially published result for this championship');
    if (source.entryStatus !== 'COMPETING') {
      throw new Error(`${source.entryStatus} entries cannot establish ISSF records`);
    }
    if (source.subjectKind === 'TEAM' && source.members?.length !== 3) {
      throw new Error('A three-member Team record source must preserve all three member results');
    }
    assertRecordCode({
      code: input.code,
      resultScope: input.resultScope,
      resultBasis: input.resultBasis,
      scoreX10: source.scoreX10,
      benchmarkScoreX10: input.benchmarkScoreX10,
      olympicGamesConfirmed: input.olympicGamesConfirmed,
    });
    const existingClaims = this.repository.findRecordClaims(input.championshipId);
    const existingEntries = this.repository.findRecordClaimEntries(existingClaims.map((claim) => claim.id));
    const duplicate = existingClaims.find(
      (claim) =>
        claim.source.resultId === source.resultId &&
        claim.source.resultScope === source.resultScope &&
        claim.source.snapshotRevision === source.snapshotRevision &&
        claim.code === input.code &&
        recordClaimStatus(existingEntries.get(claim.id) ?? []) !== 'VOID',
    );
    if (duplicate) {
      throw new Error('A non-void claim already exists for this record code and Official result revision');
    }
    this.repository.appendRecordClaim({
      id: crypto.randomUUID(),
      championshipId: input.championshipId,
      source,
      code: input.code,
      resultBasis: input.resultBasis,
      benchmarkScoreX10: input.benchmarkScoreX10,
      ruleReference: recordRule(input.code),
      claimedBy: requiredText(input.claimedBy, 'claimedBy'),
      achievedAt: validDate(new Date(input.achievedAt), 'achievedAt'),
      createdAt: this.now(),
    });
  }

  appendEntry(input: {
    championshipId: string;
    claimId: string;
    type: RecordClaimEntry['type'];
    statement: string;
    officialName: string;
    appointmentId?: string;
    reference?: string;
  }): void {
    const claim = this.repository.findRecordClaimById(input.claimId);
    if (!claim || claim.championshipId !== input.championshipId) throw new Error('Record claim not found');
    const entries = this.repository.findRecordClaimEntries([claim.id]).get(claim.id) ?? [];
    const status = recordClaimStatus(entries);
    assertRecordTransition(status, input.type);
    if (input.type === 'TD_CONFIRMED') {
      const appointment = this.officials.active(input.championshipId).find((entry) => entry.id === input.appointmentId);
      if (!appointment || appointment.role !== 'TECHNICAL_DELEGATE') {
        throw new Error('An active Technical Delegate appointment must confirm the record report');
      }
      if (appointment.officialName !== input.officialName.trim()) {
        throw new Error('The confirming name must match the selected Technical Delegate appointment');
      }
    }
    if (input.type === 'TECHNICAL_COMMITTEE_VERIFIED' && !input.reference?.trim()) {
      throw new Error('ISSF Technical Committee verification requires a reference');
    }
    if (input.type === 'VOID' && status === 'VERIFIED' && !input.reference?.trim()) {
      throw new Error('Voiding a verified record claim requires a formal correction or withdrawal reference');
    }
    this.repository.appendRecordClaimEntry({
      id: crypto.randomUUID(),
      claimId: claim.id,
      type: input.type,
      statement: requiredText(input.statement, 'statement'),
      officialName: requiredText(input.officialName, 'officialName'),
      appointmentId: optionalText(input.appointmentId),
      reference: optionalText(input.reference),
      recordedAt: this.now(),
    });
  }
}

function recordRule(code: RecordCode): string {
  if (['OR', 'EOR', 'QOR', 'EQOR'].includes(code)) return 'ISSF 3.10.2.1, 6.14.9.1, 6.14.9.4, Annex R';
  if (['QWR', 'EQWR', 'QWRJ', 'EQWRJ'].includes(code)) {
    return 'ISSF 3.10.2.3, 6.14.9.3, 6.14.9.4, Annex R';
  }
  if (['WRJ', 'EWRJ'].includes(code)) return 'ISSF 3.10.2.2, 6.14.9.2, 6.14.9.4, Annex R';
  return 'ISSF 3.10.2.2, 6.14.9, 6.14.9.4, Annex R';
}
