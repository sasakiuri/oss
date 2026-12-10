import type { BookAwardReviewInput } from '@/shared/ipc/contracts/bookAwardReview.schema';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import { optionalText, requiredText } from '@/main/domain/guards';
import type { ArchiveFileGateway } from '@/main/modules/operational-archives';
import {
  OfficialSigningPolicy,
  type IOfficialSigningPolicy,
  type OfficialSigningRequest,
} from '@/main/modules/official-signing';
import type {
  ResultsBookWorkspaceDto,
  ResultScope,
  WithdrawBookInput,
  RecordBookCorrectionNoticeInput,
  RecordBookAwardInput,
  RecordBookTransferInput,
} from '@/shared/ipc/contracts';

import {
  describeBookExportFailure,
  type IResultsBookDocumentExporter,
  type ResultsBookDocumentFormat,
  type ResultsBookExportResult,
} from './IResultsBookDocumentExporter';
import { publicResultsBookContent } from '../domain/publicResultsBookContent';
import type { IResultsBookRepository } from '../domain/IResultsBookRepository';
import type {
  ChampionshipOfficialEntry,
  IResultsBookSource,
  RecordClaim,
  RecordClaimEntry,
  ResultsBookFinalization,
  ResultsBookSignature,
  ResultsBookSummary,
  ResultsBookVersion,
} from '../domain/ResultsBookModels';
import {
  activeChampionshipOfficials,
  assertRecordCode,
  assertRecordTransition,
  currentRecordClaimIds,
  isJuryChair,
  isResultsBookCertifier,
  recordClaimStatus,
  requiredResultsBookSigners,
  type ChampionshipOfficialRole,
  type RecordCode,
  type RecordResultBasis,
} from '../domain/ResultsBookPolicy';

interface BookCertificationInput {
  championshipId: string;
  bookId: string;
  officialName: string;
  statement: string;
}

export class ResultsBookService {
  constructor(
    private readonly repository: IResultsBookRepository,
    private readonly source: IResultsBookSource,
    private readonly files: ArchiveFileGateway,
    private readonly now: () => Date = () => new Date(),
    private readonly documentExporter?: IResultsBookDocumentExporter,
    private readonly signing: IOfficialSigningPolicy = new OfficialSigningPolicy(),
    private readonly publicationChanged?: (championshipId: string, bookId: string) => void,
  ) {}

  async getWorkspace(championshipId: string): Promise<ResultsBookWorkspaceDto> {
    const officialEntries = this.repository.findOfficialEntries(championshipId);
    const officials = activeChampionshipOfficials(officialEntries);
    const certifiers = officials.filter((entry) => isResultsBookCertifier(entry.role));
    const claims = this.repository.findRecordClaims(championshipId);
    const claimEntries = this.repository.findRecordClaimEntries(claims.map((claim) => claim.id));
    const eligibleRecordResults = await this.source.eligibleRecordResults(championshipId);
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

  async appointOfficial(input: {
    championshipId: string;
    role: ChampionshipOfficialRole;
    officialName: string;
    organization?: string;
    statement: string;
    recordedBy: string;
    officialActorId?: string;
  }): Promise<ResultsBookWorkspaceDto> {
    const account = input.officialActorId ? this.signing.resolveAccount(input.officialActorId) : null;
    const officialName = account?.name ?? requiredText(input.officialName, 'officialName');
    const active = activeChampionshipOfficials(this.repository.findOfficialEntries(input.championshipId));
    if (
      active.some(
        (entry) =>
          entry.role === input.role &&
          (entry.officialName === officialName || (account && entry.officialActorId === account.id)),
      )
    ) {
      throw new Error('This official already has an active appointment in that role');
    }
    this.repository.appendOfficialEntry({
      id: crypto.randomUUID(),
      championshipId: input.championshipId,
      operation: 'APPOINT',
      role: input.role,
      officialName,
      officialActorId: account?.id ?? null,
      organization: optionalText(input.organization),
      statement: requiredText(input.statement, 'statement'),
      recordedBy: requiredText(input.recordedBy, 'recordedBy'),
      recordedAt: this.now(),
      reversesEntryId: null,
    });
    return this.getWorkspace(input.championshipId);
  }

  async revokeOfficial(input: {
    championshipId: string;
    appointmentId: string;
    statement: string;
    recordedBy: string;
  }): Promise<ResultsBookWorkspaceDto> {
    const entries = this.repository.findOfficialEntries(input.championshipId);
    const appointment = activeChampionshipOfficials(entries).find((entry) => entry.id === input.appointmentId);
    if (!appointment) throw new Error('The selected official appointment is not active');
    this.repository.appendOfficialEntry({
      ...appointment,
      id: crypto.randomUUID(),
      operation: 'REVOKE',
      statement: requiredText(input.statement, 'statement'),
      recordedBy: requiredText(input.recordedBy, 'recordedBy'),
      recordedAt: this.now(),
      reversesEntryId: appointment.id,
    });
    return this.getWorkspace(input.championshipId);
  }

  async createRecordClaim(input: {
    championshipId: string;
    resultId: string;
    resultScope: ResultScope;
    code: RecordCode;
    resultBasis: RecordResultBasis;
    benchmarkScoreX10: number;
    olympicGamesConfirmed: boolean;
    claimedBy: string;
    achievedAt: string;
  }): Promise<ResultsBookWorkspaceDto> {
    const source = (await this.source.eligibleRecordResults(input.championshipId)).find(
      (result) => result.resultId === input.resultId && result.resultScope === input.resultScope,
    );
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
      achievedAt: validDate(input.achievedAt, 'achievedAt'),
      createdAt: this.now(),
    });
    return this.getWorkspace(input.championshipId);
  }

  async appendRecordClaimEntry(input: {
    championshipId: string;
    claimId: string;
    type: RecordClaimEntry['type'];
    statement: string;
    officialName: string;
    appointmentId?: string;
    reference?: string;
  }): Promise<ResultsBookWorkspaceDto> {
    const claim = this.repository.findRecordClaimById(input.claimId);
    if (!claim || claim.championshipId !== input.championshipId) throw new Error('Record claim not found');
    const entries = this.repository.findRecordClaimEntries([claim.id]).get(claim.id) ?? [];
    const status = recordClaimStatus(entries);
    assertRecordTransition(status, input.type);
    if (input.type === 'TD_CONFIRMED') {
      const appointment = activeChampionshipOfficials(this.repository.findOfficialEntries(input.championshipId)).find(
        (entry) => entry.id === input.appointmentId,
      );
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
    return this.getWorkspace(input.championshipId);
  }

  async generateBook(championshipId: string, createdBy: string): Promise<ResultsBookWorkspaceDto> {
    const id = crypto.randomUUID();
    this.repository.reserveBook(id, championshipId, requiredText(createdBy, 'createdBy'), this.now());
    const officialEntries = this.repository.findOfficialEntries(championshipId);
    const officials = activeChampionshipOfficials(officialEntries);
    const { verified: claims, unresolved } = this.classifyBookClaims(championshipId);
    const built = await this.source.build(championshipId, officialEntries, claims);
    const requiredSigners = requiredResultsBookSigners(
      officials.map((entry) => ({
        appointmentId: entry.id,
        role: entry.role,
        officialName: entry.officialName,
        organization: entry.organization,
        officialActorId: entry.officialActorId ?? null,
      })),
    ).map(({ appointmentId, role, officialName, officialActorId }) => ({
      appointmentId,
      role,
      officialName,
      officialActorId,
    }));
    const findings = [...built.findings];
    if (!officials.some((entry) => entry.role === 'TECHNICAL_DELEGATE')) {
      findings.push('No active Technical Delegate is appointed');
    }
    if (!officials.some((entry) => isJuryChair(entry.role))) {
      findings.push('No active Jury Chairman is appointed');
    }
    for (const item of unresolved) {
      findings.push(
        `Record claim ${item.claim.code} for ${item.claim.source.subjectName} is unresolved (${item.status})`,
      );
    }
    this.repository.appendBook({
      id,
      sourceHash: built.sourceHash,
      contentJson: JSON.stringify(built.content),
      findings: [...new Set(findings)],
      requiredSigners,
    });
    return this.getWorkspace(championshipId);
  }

  async signBook(
    input: Pick<OfficialSigningRequest, 'method' | 'recordedBy' | 'evidenceReference'> & {
      championshipId: string;
      bookId: string;
      appointmentId: string;
      statement: string;
    },
  ): Promise<ResultsBookWorkspaceDto> {
    const book = this.requireBook(input.bookId, input.championshipId);
    if (this.repository.findFinalization(book.id))
      throw new Error('A certified Results Book cannot receive more signatures');
    const signer = book.requiredSigners.find((item) => item.appointmentId === input.appointmentId);
    if (!signer) throw new Error('This appointment is not an authorized signer for this Results Book version');
    const active = activeChampionshipOfficials(this.repository.findOfficialEntries(input.championshipId));
    if (!active.some((entry) => entry.id === signer.appointmentId)) {
      throw new Error('The selected signer appointment is no longer active; generate a revised Results Book');
    }
    if (this.repository.findSignatures(book.id).some((signature) => signature.appointmentId === signer.appointmentId)) {
      throw new Error('This official already signed this Results Book version');
    }
    const signingEvidence = this.signing.authorize({
      ...input,
      officialName: signer.officialName,
      officialActorId: signer.officialActorId,
    });
    this.repository.appendSignature({
      id: crypto.randomUUID(),
      bookId: book.id,
      ...signer,
      statement: requiredText(input.statement, 'statement'),
      signedAt: this.now(),
      signingEvidence,
    });
    return this.getWorkspace(input.championshipId);
  }

  async prepareBookPdf(input: BookCertificationInput): Promise<ResultsBookWorkspaceDto> {
    const book = await this.bookForCertification(input);
    await this.recordFileAttempt(book.id, 'PDF', 'REVIEW', () => this.saveReviewCopy(book, input));
    return this.getWorkspace(input.championshipId);
  }

  private async saveReviewCopy(book: ResultsBookVersion, input: BookCertificationInput) {
    const exporter = this.requireDocumentExporter();
    let proof = this.repository.findPdfProof(book.id);
    if (!proof) {
      const preparedAt = this.now().toISOString();
      const document = this.bookDocument(book, input.officialName, input.statement, { preparedAt });
      const { bytes, rendererDigest } = await exporter.renderPdf(document);
      this.repository.savePdfProof(
        book.id,
        {
          sha256: pdfDigest(bytes),
          rendererDigest,
          preparedAt,
          officialName: input.officialName,
          statement: input.statement,
        },
        bytes,
      );
      proof = this.repository.findPdfProof(book.id);
    }
    if (!proof || proof.officialName !== input.officialName || proof.statement !== input.statement) {
      throw new Error('This edition already has a different PDF proof. Review that proof or generate a new edition.');
    }
    this.requirePublicPdf(book.id, proof.publicProjection);
    if (pdfDigest(proof.bytes) !== proof.sha256) throw new Error('The stored PDF differs from its recorded digest');
    const copy = await exporter.savePdf(proof.bytes, `review-results-book-v${book.versionNumber}.pdf`);
    if (copy.status === 'COMPLETED') {
      if (copy.sha256 !== proof.sha256) throw new Error('Saved PDF differs from the proof');
      this.repository.recordPdfReviewCopy(book.id, proof.sha256, this.now().toISOString());
    }
    return copy;
  }

  async finalizeBook(input: BookCertificationInput & { pdfSha256: string }): Promise<ResultsBookWorkspaceDto> {
    const book = await this.bookForCertification(input);
    const proof = this.repository.findPdfProof(book.id);
    if (
      !proof?.reviewSavedAt ||
      proof.sha256 !== input.pdfSha256 ||
      pdfDigest(proof.bytes) !== input.pdfSha256 ||
      proof.officialName !== input.officialName ||
      proof.statement !== input.statement
    ) {
      throw new Error('Review the matching PDF proof before certifying this edition');
    }
    this.requirePublicPdf(book.id, proof.publicProjection);
    this.repository.appendFinalization({
      id: crypto.randomUUID(),
      bookId: book.id,
      sourceHash: book.sourceHash,
      statement: proof.statement,
      officialName: proof.officialName,
      finalizedAt: this.now(),
      pdfSha256: proof.sha256,
    });
    this.publicationChanged?.(input.championshipId, book.id);
    return this.getWorkspace(input.championshipId);
  }

  private async bookForCertification(input: BookCertificationInput) {
    const book = this.requireBook(input.bookId, input.championshipId);
    if (this.repository.findFinalization(book.id)) throw new Error('This Results Book is already certified');
    if (book.findings.length > 0) throw new Error(`Resolve Results Book findings: ${book.findings.join('; ')}`);
    const signatures = this.repository.findSignatures(book.id);
    const signed = new Set(signatures.map((signature) => signature.appointmentId));
    const missing = book.requiredSigners.filter((signer) => !signed.has(signer.appointmentId));
    if (missing.length > 0)
      throw new Error(`Missing certification signatures: ${missing.map((item) => item.officialName).join(', ')}`);
    const claims = this.classifyBookClaims(input.championshipId);
    if (claims.unresolved.length > 0) {
      throw new Error('Resolve all open record claims before certifying the Results Book');
    }
    const current = await this.source.build(
      input.championshipId,
      this.repository.findOfficialEntries(input.championshipId),
      claims.verified,
    );
    const currentSigners = activeChampionshipOfficials(
      this.repository.findOfficialEntries(input.championshipId),
    ).filter((entry) => isResultsBookCertifier(entry.role));
    if (!signerAppointmentsCurrent(book, currentSigners)) {
      throw new Error('Official appointments changed; generate and sign a new Results Book version');
    }
    if (current.findings.length > 0) {
      throw new Error(`Resolve current Results Book findings: ${current.findings.join('; ')}`);
    }
    if (current.sourceHash !== book.sourceHash) {
      throw new Error('Results Book source data changed; generate and sign a new version');
    }
    return book;
  }

  getPublicationStatus(bookId: string) {
    const status = this.repository.findPublicationStatus(bookId);
    if (!status) throw new Error('No published edition with this ID');
    return { ...status, confirmedAt: this.now().toISOString() };
  }

  async withdrawBook(input: WithdrawBookInput): Promise<ResultsBookWorkspaceDto> {
    const book = this.requireBook(input.bookId, input.championshipId);
    if (!this.repository.findFinalization(book.id)) throw new Error('Only a certified Results Book can be withdrawn');
    const issuedBy = requiredText(input.issuedBy, 'Issuing authority');
    const evidenceReference = requiredText(input.evidenceReference, 'Withdrawal decision reference');
    const recorder = this.signing.authorize({
      method: 'EXTERNAL',
      officialName: issuedBy,
      evidenceReference,
      recordedBy: input.recordedBy,
    });
    const changed = this.repository.recordWithdrawal(book.id, {
      issuedBy,
      evidenceReference,
      reason: requiredText(input.reason, 'Withdrawal reason'),
      recordedBy: recorder.recordedBy,
      recorderActorId: recorder.actorId,
      recordedAt: this.now().toISOString(),
    });
    if (changed) this.publicationChanged?.(input.championshipId, book.id);
    return this.getWorkspace(input.championshipId);
  }

  reviewAward(input: BookAwardReviewInput) {
    return this.repository.reviewAward(input);
  }

  async recordAward(
    input: RecordBookAwardInput,
    recorder: { id: string; name: string } | null,
  ): Promise<ResultsBookWorkspaceDto> {
    const { championshipId, bookId, recordedBy, ...facts } = input;
    this.requireBook(bookId, championshipId);
    const now = this.now();
    const occurred = validDate(facts.occurredAt, 'Award event time');
    if (occurred > now) throw new Error('Record the award event after it occurred');
    this.repository.recordAward(bookId, {
      ...facts,
      occurredAt: occurred.toISOString(),
      recordedAt: now.toISOString(),
      recorderActorId: recorder?.id ?? null,
      recordedBy: recorder?.name ?? requiredText(recordedBy ?? '', 'Recorder name'),
    });
    return this.getWorkspace(championshipId);
  }

  async recordTransferEvent(
    input: RecordBookTransferInput,
    recorder: { id: string; name: string } | null,
  ): Promise<ResultsBookWorkspaceDto> {
    const { championshipId, bookId, recordedBy, ...facts } = input;
    this.requireBook(bookId, championshipId);
    const now = this.now(),
      occurred = validDate(facts.occurredAt, 'Transfer event time');
    if (occurred > now) throw new Error('Record the transfer event after it occurred');
    this.repository.recordTransferEvent(bookId, {
      ...facts,
      occurredAt: occurred.toISOString(),
      recordedAt: now.toISOString(),
      recorderActorId: recorder?.id ?? null,
      recordedBy: recorder?.name ?? requiredText(recordedBy ?? '', 'Recorder name'),
      reference: requiredText(facts.reference, 'Transfer evidence reference'),
      recipientSystem: requiredText(facts.recipientSystem, 'Recipient system'),
    });
    return this.getWorkspace(championshipId);
  }

  async recordCorrectionNotice(
    input: RecordBookCorrectionNoticeInput,
    recorder: { id: string; name: string } | null,
  ): Promise<ResultsBookWorkspaceDto> {
    const book = this.requireBook(input.bookId, input.championshipId);
    if (this.repository.findPublicationStatus(book.id)?.currentStatus !== 'WITHDRAWN') {
      throw new Error('Withdraw the affected edition before recording a correction notice');
    }
    const recordedAt = this.now();
    const notifiedAt = validDate(input.notifiedAt, 'Notification time');
    if (notifiedAt > recordedAt) throw new Error('Record the correction after notice has been given');
    this.repository.recordCorrectionNotice(book.id, {
      id: input.id,
      audience: requiredText(input.audience, 'Recipients and channel'),
      noticeReference: requiredText(input.noticeReference, 'Correction notice reference'),
      recoveryLimits: requiredText(input.recoveryLimits, 'Recovery limits'),
      notifiedAt: notifiedAt.toISOString(),
      recordedBy: recorder?.name ?? requiredText(input.recordedBy ?? '', 'Recorder name'),
      recorderActorId: recorder?.id ?? null,
      recordedAt: recordedAt.toISOString(),
    });
    return this.getWorkspace(input.championshipId);
  }

  private requirePublicPdf(bookId: string, publicProjection: number): void {
    if (publicProjection === 1) return;
    const privateSignature = this.repository
      .findSignatures(bookId)
      .some(
        ({ officialName, signingEvidence }) =>
          signingEvidence && (signingEvidence.evidenceReference || signingEvidence.recordedBy !== officialName),
      );
    if (privateSignature)
      throw new Error(
        'This earlier PDF contains private signing details. Generate and certify a new edition for distribution.',
      );
  }

  async exportBook(
    bookId: string,
    format: 'JSON' | ResultsBookDocumentFormat = 'JSON',
    purpose: 'DISTRIBUTION' | 'ARCHIVE' = 'DISTRIBUTION',
  ) {
    const book = this.repository.findBookById(bookId);
    if (!book) throw new Error('Results Book not found');
    const finalization = this.repository.findFinalization(book.id);
    if (!finalization) throw new Error('Only a certified Results Book can be exported as official');
    return this.recordFileAttempt(book.id, format, purpose, () =>
      this.writeCertifiedBook(book, finalization, format, purpose),
    );
  }

  private async recordFileAttempt(
    bookId: string,
    format: 'JSON' | ResultsBookDocumentFormat,
    purpose: 'REVIEW' | 'DISTRIBUTION' | 'ARCHIVE',
    write: () => Promise<ResultsBookExportResult>,
  ) {
    const id = crypto.randomUUID();
    this.repository.startExport(id, bookId, format, purpose, this.now());
    let result: ResultsBookExportResult;
    try {
      result = await write();
    } catch (error) {
      this.repository.finishExport(id, {
        status: 'FAILED',
        error: describeBookExportFailure(error),
      });
      throw error;
    }
    this.repository.finishExport(
      id,
      result.status === 'COMPLETED' ? { status: 'SUCCEEDED', sha256: result.sha256 } : { status: 'CANCELLED' },
    );
    return result;
  }

  private async writeCertifiedBook(
    book: ResultsBookVersion,
    finalization: ResultsBookFinalization,
    format: 'JSON' | ResultsBookDocumentFormat,
    purpose: 'ARCHIVE' | 'DISTRIBUTION',
  ): Promise<ResultsBookExportResult> {
    const commit =
      purpose === 'DISTRIBUTION'
        ? (replaceFile: () => void) => this.repository.commitDistribution(book.id, replaceFile)
        : undefined;
    const fileName = `${purpose === 'DISTRIBUTION' ? 'official' : 'archived'}-results-book-v${book.versionNumber}.${format.toLowerCase()}`;
    if (format === 'PDF' && finalization.pdfSha256 !== null) {
      const proof = this.repository.findPdfProof(book.id);
      if (!proof || proof.sha256 !== finalization.pdfSha256 || pdfDigest(proof.bytes) !== finalization.pdfSha256) {
        throw new Error('The certified PDF could not be verified');
      }
      if (purpose === 'DISTRIBUTION') this.requirePublicPdf(book.id, proof.publicProjection);
      return this.requireDocumentExporter().savePdf(proof.bytes, fileName, commit);
    }
    const document = this.bookDocument(book, finalization.officialName, finalization.statement, {
      finalizedAt: finalization.finalizedAt.toISOString(),
    });
    if (format !== 'JSON') {
      return this.requireDocumentExporter().export(document, format, fileName, commit);
    }
    const destination = await this.files.chooseResultsBookDestination(fileName);
    if (!destination) return { status: 'CANCELLED' };
    const output = `${JSON.stringify(document)}\n`;
    await this.files.writeUtf8Atomic(destination, output, commit);
    return {
      status: 'COMPLETED',
      path: destination,
      fileName: basename(destination),
      sizeBytes: Buffer.byteLength(output),
      sha256: createHash('sha256').update(output).digest('hex'),
    };
  }

  private requireDocumentExporter() {
    if (!this.documentExporter) throw new Error('Readable Results Book export is unavailable');
    return this.documentExporter;
  }

  private bookDocument(
    book: ResultsBookVersion,
    officialName: string,
    statement: string,
    date: { preparedAt: string } | { finalizedAt: string },
  ) {
    const content = publicResultsBookContent(JSON.parse(book.contentJson));
    return {
      ...content,
      publicationVersion: { bookId: book.id, number: book.versionNumber, createdAt: book.createdAt.toISOString() },
      resultsCertification: {
        ...content.resultsCertification,
        sourceHash: book.sourceHash,
        requiredSigners: book.requiredSigners.map(({ role, officialName }) => ({ role, officialName })),
        signatures: this.repository.findSignatures(book.id).map((signature) => ({
          role: signature.role,
          officialName: signature.officialName,
          statement: signature.statement,
          signedAt: signature.signedAt.toISOString(),
          signingEvidence: signature.signingEvidence ? { method: signature.signingEvidence.method } : null,
        })),
        finalizedBy: officialName,
        ...date,
        statement,
      },
    };
  }

  private classifyBookClaims(championshipId: string): {
    verified: RecordClaim[];
    unresolved: Array<{ claim: RecordClaim; status: ReturnType<typeof recordClaimStatus> }>;
  } {
    const claims = this.repository.findRecordClaims(championshipId);
    const entries = this.repository.findRecordClaimEntries(claims.map((claim) => claim.id));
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

  private requireBook(bookId: string, championshipId: string): ResultsBookVersion {
    const book = this.repository.findBookById(bookId);
    if (!book || book.championshipId !== championshipId) throw new Error('Results Book not found');
    return book;
  }
}

function signerAppointmentsCurrent(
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

function recordRule(code: RecordCode): string {
  if (['OR', 'EOR', 'QOR', 'EQOR'].includes(code)) return 'ISSF 3.10.2.1, 6.14.9.1, 6.14.9.4, Annex R';
  if (['QWR', 'EQWR', 'QWRJ', 'EQWRJ'].includes(code)) {
    return 'ISSF 3.10.2.3, 6.14.9.3, 6.14.9.4, Annex R';
  }
  if (['WRJ', 'EWRJ'].includes(code)) return 'ISSF 3.10.2.2, 6.14.9.2, 6.14.9.4, Annex R';
  return 'ISSF 3.10.2.2, 6.14.9, 6.14.9.4, Annex R';
}

function validDate(value: string, name: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`${name} must be valid`);
  return date;
}

function pdfDigest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
