import { useState } from 'react';
import { BadgeCheck, Download } from 'lucide-react';

import type { OfficialSigningMethod, ResultsBookDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { inputClass, stackedLabelClass } from '../shared/common/formClasses';
import { officialSigningRequest } from '../shared/common/officialSigningRequest';

import { BookAwardHistory } from './BookAwardHistory';
import { BookTransferHistory } from './BookTransferHistory';
import { BookCorrectionNotices } from './BookCorrectionNotices';
import { ResultsBookWithdrawalForm } from './ResultsBookWithdrawalForm';
import { ResultsBookField } from './ResultsBookField';
import { roleLabel } from './resultsBookPresentation';
import type { ResultsBookCommands } from './useResultsBookWorkspace';

const exportStatus = {
  UNCONFIRMED: 'Completion unconfirmed',
  SUCCEEDED: 'Saved',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
} as const;

interface ResultsBookVersionsFormProps {
  books: ResultsBookDto[] | undefined;
  currentBookId: string | null | undefined;
  busy: boolean;
  commands: Pick<
    ResultsBookCommands,
    | 'generateBook'
    | 'signBook'
    | 'prepareBookPdf'
    | 'finalizeBook'
    | 'withdrawBook'
    | 'recordCorrectionNotice'
    | 'recordAward'
    | 'recordTransferEvent'
    | 'exportBook'
    | 'downloadStatus'
  >;
}

/** Generates Results Book versions, records their signatures, certifies and exports them. */
export function ResultsBookVersionsForm({ books, currentBookId, busy, commands }: ResultsBookVersionsFormProps) {
  const [bookCreatedBy, setBookCreatedBy] = useState('');
  const [signatureStatement, setSignatureStatement] = useState('I certify this Results Book version');
  const [signatureMethod, setSignatureMethod] = useState<OfficialSigningMethod>('SELF');
  const [signatureRecorder, setSignatureRecorder] = useState('');
  const [signatureEvidence, setSignatureEvidence] = useState('');
  const [finalizedBy, setFinalizedBy] = useState('');
  const [finalizationStatement, setFinalizationStatement] = useState(
    'Required contents and certification signatures have been verified',
  );

  const generateBook = () => commands.generateBook({ createdBy: bookCreatedBy.trim() });

  const signBook = (bookId: string, appointmentId: string) =>
    commands.signBook({
      bookId,
      appointmentId,
      statement: signatureStatement.trim(),
      ...officialSigningRequest(signatureMethod, signatureRecorder, signatureEvidence),
    });

  return (
    <>
      <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <ResultsBookField label="Version prepared by" value={bookCreatedBy} onChange={setBookCreatedBy} />
        <ResultsBookField label="Signer statement" value={signatureStatement} onChange={setSignatureStatement} />
        <ResultsBookField label="Finalized by" value={finalizedBy} onChange={setFinalizedBy} />
        <ResultsBookField
          label="Finalization statement"
          value={finalizationStatement}
          onChange={setFinalizationStatement}
        />
      </div>
      <div className="mt-3 grid gap-2 md:grid-cols-3">
        <label className={stackedLabelClass}>
          Signature method
          <select
            className={inputClass}
            value={signatureMethod}
            onChange={(event) => setSignatureMethod(event.target.value as OfficialSigningMethod)}
          >
            <option value="SELF">Personal signature</option>
            <option value="EXTERNAL">Record an external signature</option>
          </select>
        </label>
        {signatureMethod === 'EXTERNAL' && (
          <>
            <ResultsBookField
              label="Recorded by (uses signed-in operator when available)"
              value={signatureRecorder}
              onChange={setSignatureRecorder}
            />
            <ResultsBookField
              label="Signed document / evidence reference"
              value={signatureEvidence}
              onChange={setSignatureEvidence}
            />
          </>
        )}
      </div>
      <p className="mt-2 text-xs text-vscode-text-muted">
        Personal signing checks the linked account when signed in. Without sign-in, it is recorded as a manual
        confirmation. External signatures require evidence and retain the recorder separately from the appointed
        official.
      </p>
      <Button className="mt-3" size="sm" disabled={!bookCreatedBy.trim() || busy} onClick={() => void generateBook()}>
        Generate book version
      </Button>
      <ul className="mt-3 space-y-3">
        {[...(books ?? [])].reverse().map((book) => {
          const proof = book.pdfProof;
          const archive = book.status === 'WITHDRAWN' || (book.status === 'CERTIFIED' && book.id !== currentBookId);
          const signedAppointments = new Set(book.signatures.map((signature) => signature.appointmentId));
          const allSigned = book.requiredSigners.every((signer) => signedAppointments.has(signer.appointmentId));
          return (
            <li key={book.id} className="rounded-[3px] border border-vscode-border p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 font-medium text-vscode-text">
                  {book.status === 'CERTIFIED' && <BadgeCheck size={14} className="text-vscode-success" />}
                  Version {book.versionNumber} · {book.status} · {book.sourceHash.slice(0, 12)}…
                  {book.publicationStatus === 'REVIEW_REQUIRED' &&
                    ' · Reference results only — official distribution on hold'}
                </p>
                <div className="flex flex-wrap gap-2">
                  {book.status === 'DRAFT' && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={
                          busy ||
                          book.findings.length > 0 ||
                          !book.signerAppointmentsCurrent ||
                          !allSigned ||
                          (!proof && (!finalizedBy.trim() || !finalizationStatement.trim()))
                        }
                        onClick={() =>
                          void commands.prepareBookPdf({
                            bookId: book.id,
                            officialName: proof?.officialName ?? finalizedBy.trim(),
                            statement: proof?.statement ?? finalizationStatement.trim(),
                          })
                        }
                      >
                        Save PDF for review
                      </Button>
                      {proof?.reviewSavedAt && (
                        <Button
                          size="sm"
                          disabled={busy || !book.signerAppointmentsCurrent || !allSigned}
                          onClick={() =>
                            void commands.finalizeBook({
                              bookId: book.id,
                              officialName: proof.officialName,
                              statement: proof.statement,
                              pdfSha256: proof.sha256,
                            })
                          }
                        >
                          Certify
                        </Button>
                      )}
                    </>
                  )}
                  {book.status !== 'DRAFT' && (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void commands.downloadStatus(book.id)}
                      >
                        Download status notice
                      </Button>
                      {(['JSON', 'HTML', 'PDF'] as const).map((format) => (
                        <Button
                          key={format}
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => void commands.exportBook(book.id, format, archive)}
                        >
                          <Download size={13} aria-hidden="true" /> {archive ? 'Save archive' : 'Export'} {format}
                        </Button>
                      ))}
                    </>
                  )}
                </div>
              </div>
              <p className="mt-1 break-all text-vscode-text-muted">Book ID {book.id}</p>
              {proof && (
                <div className="mt-1 text-vscode-text-muted">
                  <p className="break-all">PDF SHA-256 {proof.sha256}</p>
                  {book.status === 'DRAFT' && (
                    <p>
                      {proof.officialName} · {proof.statement}
                    </p>
                  )}
                </div>
              )}
              {book.finalizedAt && (
                <BookAwardHistory book={book} editions={books ?? []} busy={busy} record={commands.recordAward} />
              )}
              {book.status === 'CERTIFIED' && (
                <ResultsBookWithdrawalForm bookId={book.id} busy={busy} withdraw={commands.withdrawBook} />
              )}
              {book.withdrawal && (
                <div className="mt-2 text-vscode-warning">
                  <p>
                    Withdrawn by {book.withdrawal.issuedBy} · {book.withdrawal.reason}
                  </p>
                  <p>
                    Decision reference: {book.withdrawal.evidenceReference} · Recorded by {book.withdrawal.recordedBy} ·{' '}
                    {new Date(book.withdrawal.recordedAt).toLocaleString()}
                  </p>
                </div>
              )}
              {book.withdrawal && (
                <BookCorrectionNotices
                  bookId={book.id}
                  notices={book.correctionNotices ?? []}
                  busy={busy}
                  record={commands.recordCorrectionNotice}
                />
              )}
              {book.exports.length > 0 && (
                <details className="mt-2">
                  <summary>Export history ({book.exports.length})</summary>
                  <ul className="mt-1 space-y-1">
                    {book.exports.map((attempt) => (
                      <li key={attempt.id}>
                        {attempt.purpose === 'REVIEW'
                          ? 'Review PDF'
                          : attempt.purpose === 'ARCHIVE'
                            ? `Archive ${attempt.format}`
                            : attempt.format}{' '}
                        · {exportStatus[attempt.status]} · {new Date(attempt.startedAt).toLocaleString()}
                        {attempt.status === 'SUCCEEDED' && attempt.purpose === 'DISTRIBUTION' && attempt.sha256 ? (
                          <BookTransferHistory
                            bookId={book.id}
                            attempt={attempt}
                            edition={book.versionNumber}
                            download={commands.downloadStatus}
                            current={book.status === 'CERTIFIED' && book.id === currentBookId}
                            busy={busy}
                            record={commands.recordTransferEvent}
                          />
                        ) : null}
                        {attempt.error && ` · ${attempt.error}`}
                        {attempt.sha256 && <code className="block break-all">SHA-256 {attempt.sha256}</code>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {book.status === 'DRAFT' && !book.signerAppointmentsCurrent && (
                <p className="mt-2 text-vscode-warning">
                  Signer appointments changed. Generate a new book version and collect new signatures.
                </p>
              )}
              {book.findings.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-vscode-warning">
                  {book.findings.map((finding) => (
                    <li key={finding}>{finding}</li>
                  ))}
                </ul>
              )}
              <ul className="mt-2 space-y-1">
                {book.requiredSigners.map((signer) => {
                  const signed = signedAppointments.has(signer.appointmentId);
                  const evidence = book.signatures.find(
                    (signature) => signature.appointmentId === signer.appointmentId,
                  )?.signingEvidence;
                  return (
                    <li
                      key={signer.appointmentId}
                      className="flex flex-wrap items-center justify-between gap-2 text-vscode-text-muted"
                    >
                      <span>
                        {roleLabel(signer.role)} · {signer.officialName} · {signed ? 'signed' : 'signature required'}
                        {signed && ` · ${evidence?.method ?? 'Legacy record'}`}
                        {evidence && ` · recorded by ${evidence.recordedBy}`}
                        {evidence?.evidenceReference && ` · ${evidence.evidenceReference}`}
                      </span>
                      {!signed && book.status === 'DRAFT' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={
                            busy ||
                            !signatureStatement.trim() ||
                            (signatureMethod === 'EXTERNAL' && !signatureEvidence.trim())
                          }
                          onClick={() => void signBook(book.id, signer.appointmentId)}
                        >
                          {signatureMethod === 'EXTERNAL' ? 'Record signature' : 'Sign'}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
        {books?.length === 0 && <li className="text-xs text-vscode-text-muted">No Results Book versions.</li>}
      </ul>
    </>
  );
}
