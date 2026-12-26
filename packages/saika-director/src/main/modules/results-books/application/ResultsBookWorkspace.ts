// SPDX-License-Identifier: Apache-2.0
import type { ResultsBookWorkspaceDto } from '@/shared/ipc/contracts';

import type { ChampionshipOfficials } from './ChampionshipOfficials';
import type { RecordClaimService } from './RecordClaimService';
import type { IResultsBookEditionRepository } from '../domain/IResultsBookEditionRepository';
import type {
  ChampionshipOfficialEntry,
  IResultsBookSource,
  RecordClaim,
  RecordClaimEntry,
  ResultsBookSignature,
  ResultsBookSummary,
} from '../domain/ResultsBookModels';
import {
  currentRecordClaimIds,
  isResultsBookCertifier,
  recordClaimStatus,
  signerAppointmentsCurrent,
} from '../domain/ResultsBookPolicy';

/** A championship's officials, record claims and Results Book editions as the operator reviews them. */
export class ResultsBookWorkspace {
  constructor(
    private readonly officials: Pick<ChampionshipOfficials, 'active'>,
    private readonly claims: Pick<RecordClaimService, 'list'>,
    private readonly repository: Pick<IResultsBookEditionRepository, 'findBookSummaries'>,
    private readonly source: Pick<IResultsBookSource, 'eligibleRecordResults'>,
  ) {}

  read(championshipId: string): ResultsBookWorkspaceDto {
    const officials = this.officials.active(championshipId);
    const certifiers = officials.filter((entry) => isResultsBookCertifier(entry.role));
    const { claims, entries: claimEntries } = this.claims.list(championshipId);
    const eligibleRecordResults = this.source.eligibleRecordResults(championshipId);
    const currentClaims = currentRecordClaimIds(claims, eligibleRecordResults);
    const books = this.repository.findBookSummaries(championshipId);
    return {
      officials: officials.map((entry) => ({
        appointmentId: entry.id,
        role: entry.role,
        officialName: entry.officialName,
        officialActorId: entry.officialActorId ?? null,
        organization: entry.organization,
        appointedAt: entry.recordedAt.toISOString(),
      })),
      currentBookId: books.find((book) => book.publicationStatus === 'CURRENT')?.id ?? null,
      eligibleRecordResults: eligibleRecordResults.map(toEligibleResultDto),
      recordClaims: claims.map((claim) =>
        toClaimDto(claim, claimEntries.get(claim.id) ?? [], currentClaims.has(claim.id)),
      ),
      books: books.map((book) => toBookDto(book, certifiers)),
    };
  }
}

function toBookDto(
  book: ResultsBookSummary,
  certifiers: readonly ChampionshipOfficialEntry[],
): ResultsBookWorkspaceDto['books'][number] {
  return {
    id: book.id,
    championshipId: book.championshipId,
    versionNumber: book.versionNumber,
    exports: [...book.exports],
    publicationStatus: book.publicationStatus,
    pdfProof: book.pdfProof,
    sourceHash: book.sourceHash,
    findings: [...book.findings],
    requiredSigners: [...book.requiredSigners],
    signerAppointmentsCurrent: signerAppointmentsCurrent(book, certifiers),
    signatures: book.signatures.map((signature) => ({ id: signature.id, ...toSignatureDto(signature) })),
    createdBy: book.createdBy,
    createdAt: book.createdAt.toISOString(),
    status: book.withdrawal ? 'WITHDRAWN' : book.finalizedAt ? 'CERTIFIED' : 'DRAFT',
    withdrawal: book.withdrawal,
    awards: [...book.awards],
    correctionNotices: [...book.correctionNotices],
    finalizedAt: book.finalizedAt?.toISOString() ?? null,
  };
}

function toSignatureDto(signature: ResultsBookSignature) {
  return {
    appointmentId: signature.appointmentId,
    role: signature.role,
    officialName: signature.officialName,
    statement: signature.statement,
    signedAt: signature.signedAt.toISOString(),
    signingEvidence: signature.signingEvidence ?? null,
  };
}

function toClaimDto(claim: RecordClaim, entries: readonly RecordClaimEntry[], sourceCurrent: boolean) {
  return {
    id: claim.id,
    championshipId: claim.championshipId,
    source: toEligibleResultDto(claim.source),
    code: claim.code,
    resultBasis: claim.resultBasis,
    benchmarkScoreX10: claim.benchmarkScoreX10,
    ruleReference: claim.ruleReference,
    claimedBy: claim.claimedBy,
    achievedAt: claim.achievedAt.toISOString(),
    createdAt: claim.createdAt.toISOString(),
    status: recordClaimStatus(entries),
    sourceCurrent,
    entries: entries.map((entry) => ({
      id: entry.id,
      type: entry.type,
      statement: entry.statement,
      officialName: entry.officialName,
      appointmentId: entry.appointmentId,
      reference: entry.reference,
      recordedAt: entry.recordedAt.toISOString(),
    })),
  };
}

function toEligibleResultDto(result: RecordClaim['source']): ResultsBookWorkspaceDto['eligibleRecordResults'][number] {
  return {
    ...result,
    members: result.members?.map((member) => ({ ...member })),
  };
}
