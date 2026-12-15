import type { BookAwardReviewInput } from '@/shared/ipc/contracts/bookAwardReview.schema';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import { requiredText } from '@/main/domain/guards';
import type { ArchiveFileGateway } from '@/main/modules/operational-archives';
import type { IOfficialSigningPolicy, OfficialSigningRequest } from '@/main/modules/official-signing';
import type {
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
import type { ChampionshipOfficials } from './ChampionshipOfficials';
import type { RecordClaimService } from './RecordClaimService';
import { publicResultsBookContent } from '../domain/publicResultsBookContent';
import type { IResultsBookRepository } from '../domain/IResultsBookRepository';
import type { IResultsBookSource, ResultsBookFinalization, ResultsBookVersion } from '../domain/ResultsBookModels';
import {
  activeChampionshipOfficials,
  isJuryChair,
  isResultsBookCertifier,
  requiredResultsBookSigners,
  signerAppointmentsCurrent,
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
    private readonly officials: Pick<ChampionshipOfficials, 'entries' | 'active'>,
    private readonly claims: Pick<RecordClaimService, 'forBook'>,
    private readonly source: Pick<IResultsBookSource, 'build'>,
    private readonly files: ArchiveFileGateway,
    private readonly documentExporter: IResultsBookDocumentExporter,
    private readonly signing: IOfficialSigningPolicy,
    private readonly publicationChanged: (championshipId: string, bookId: string) => void,
    private readonly now: () => Date = () => new Date(),
  ) {}

  generateBook(championshipId: string, createdBy: string): void {
    const id = crypto.randomUUID();
    this.repository.reserveBook(id, championshipId, requiredText(createdBy, 'createdBy'), this.now());
    const officialEntries = this.officials.entries(championshipId);
    const officials = activeChampionshipOfficials(officialEntries);
    const { verified: claims, unresolved } = this.claims.forBook(championshipId);
    const built = this.source.build(championshipId, officialEntries, claims);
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
  }

  signBook(
    input: Pick<OfficialSigningRequest, 'method' | 'recordedBy' | 'evidenceReference'> & {
      championshipId: string;
      bookId: string;
      appointmentId: string;
      statement: string;
    },
  ): void {
    const book = this.requireBook(input.bookId, input.championshipId);
    if (this.repository.findFinalization(book.id))
      throw new Error('A certified Results Book cannot receive more signatures');
    const signer = book.requiredSigners.find((item) => item.appointmentId === input.appointmentId);
    if (!signer) throw new Error('This appointment is not an authorized signer for this Results Book version');
    const active = this.officials.active(input.championshipId);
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
  }

  async prepareBookPdf(input: BookCertificationInput): Promise<void> {
    const book = await this.bookForCertification(input);
    await this.recordFileAttempt(book.id, 'PDF', 'REVIEW', () => this.saveReviewCopy(book, input));
  }

  private async saveReviewCopy(book: ResultsBookVersion, input: BookCertificationInput) {
    const exporter = this.documentExporter;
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

  async finalizeBook(input: BookCertificationInput & { pdfSha256: string }): Promise<void> {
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
    this.publicationChanged(input.championshipId, book.id);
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
    const claims = this.claims.forBook(input.championshipId);
    if (claims.unresolved.length > 0) {
      throw new Error('Resolve all open record claims before certifying the Results Book');
    }
    const current = this.source.build(
      input.championshipId,
      this.officials.entries(input.championshipId),
      claims.verified,
    );
    const currentSigners = this.officials
      .active(input.championshipId)
      .filter((entry) => isResultsBookCertifier(entry.role));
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

  withdrawBook(input: WithdrawBookInput): void {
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
    if (changed) this.publicationChanged(input.championshipId, book.id);
  }

  reviewAward(input: BookAwardReviewInput) {
    return this.repository.reviewAward(input);
  }

  recordAward(input: RecordBookAwardInput, recorder: { id: string; name: string } | null): void {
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
  }

  recordTransferEvent(input: RecordBookTransferInput, recorder: { id: string; name: string } | null): void {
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
  }

  recordCorrectionNotice(input: RecordBookCorrectionNoticeInput, recorder: { id: string; name: string } | null): void {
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
      return this.documentExporter.savePdf(proof.bytes, fileName, commit);
    }
    const document = this.bookDocument(book, finalization.officialName, finalization.statement, {
      finalizedAt: finalization.finalizedAt.toISOString(),
    });
    if (format !== 'JSON') {
      return this.documentExporter.export(document, format, fileName, commit);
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

  private requireBook(bookId: string, championshipId: string): ResultsBookVersion {
    const book = this.repository.findBookById(bookId);
    if (!book || book.championshipId !== championshipId) throw new Error('Results Book not found');
    return book;
  }
}

function validDate(value: string, name: string): Date {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`${name} must be valid`);
  return date;
}

function pdfDigest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
