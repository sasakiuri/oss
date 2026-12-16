import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OfficialSigningPolicy } from '@/main/modules/official-signing';
import { ResultsBookSource } from '@/main/modules/results-books';

import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';
import {
  appointCertifiers,
  certify,
  CHAMPIONSHIP_ID,
  PARTICIPANT_ID,
  RESULT_ID,
  resultsBookFixture,
  SNAPSHOT_REVISION,
} from './resultsBookFixture';

describe('ResultsBookEditionService', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function setup(...args: Parameters<typeof resultsBookFixture>) {
    const fixture = resultsBookFixture(...args);
    database = fixture.database;
    return fixture;
  }

  it('preserves the reservation of an edition whose source could not be collected', async () => {
    const { service } = setup();
    const build = vi.spyOn(ResultsBookSource.prototype, 'build').mockImplementationOnce(() => {
      throw new Error('Source unavailable');
    });
    try {
      await expect(service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).rejects.toThrow('Source unavailable');
      expect((await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books).toMatchObject([{ versionNumber: 2 }]);
    } finally {
      build.mockRestore();
    }
  });

  it('assigns editions in request order', async () => {
    const { service } = setup();
    const first = service.generateBook(CHAMPIONSHIP_ID, 'First registrar');
    const second = service.generateBook(CHAMPIONSHIP_ID, 'Second registrar');
    expect((await second).books).toMatchObject([
      { versionNumber: 1, createdBy: 'First registrar' },
      { versionNumber: 2, createdBy: 'Second registrar' },
    ]);
    await first;
  });

  it('keeps independent export outcomes on the certified input, including an unconfirmed file write', async () => {
    const { service, repository, written, documentExporter } = setup();
    await appointCertifiers(service);
    const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[0]!;
    for (const signer of book.requiredSigners) {
      await service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: signer.appointmentId,
        statement: 'Checked',
      });
    }
    await certify(service, {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      officialName: 'Chair',
      statement: 'Certified',
    });
    const history = () =>
      repository.findBookSummaries(CHAMPIONSHIP_ID)[0]!.exports.filter((row) => row.purpose === 'DISTRIBUTION');
    let rejectFirst!: (reason: Error) => void;
    documentExporter.savePdf.mockClear();
    documentExporter.savePdf.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const first = service.exportBook(book.id, 'PDF');
    const [pending] = history();
    expect(pending).toMatchObject({ status: 'UNCONFIRMED', format: 'PDF', sha256: null, error: null });
    await service.exportBook(book.id, 'PDF');
    rejectFirst(Object.assign(new Error('Private output path'), { code: 'EACCES' }));
    await expect(first).rejects.toThrow('Private output path');
    documentExporter.export.mockResolvedValueOnce({ status: 'CANCELLED' });
    await expect(service.exportBook(book.id)).resolves.toEqual({ status: 'CANCELLED' });
    expect(history()).toMatchObject([
      { status: 'CANCELLED', format: 'JSON', sha256: null, error: null },
      { status: 'SUCCEEDED', format: 'PDF', sha256: repository.findPdfProof(book.id)!.sha256, error: null },
      { id: pending!.id, status: 'FAILED', error: 'The save location is not writable.', sha256: null },
    ]);
    expect(documentExporter.savePdf.mock.calls[0]?.slice(0, 2)).toEqual(
      documentExporter.savePdf.mock.calls[1]?.slice(0, 2),
    );
    expect(() => repository.finishExport(pending!.id, { status: 'CANCELLED' })).toThrow();
    vi.spyOn(repository, 'finishExport').mockImplementationOnce(() => {
      throw new Error('Receipt storage unavailable');
    });
    await expect(service.exportBook(book.id)).rejects.toThrow('Receipt storage unavailable');
    // The cancelled export saved nothing; the last one saved its file before the receipt failed.
    expect(documentExporter.export.mock.calls.map(([, format]) => format)).toEqual(['JSON', 'JSON']);
    expect(written.content).not.toBe('');
    expect(history()[0]).toMatchObject({ status: 'UNCONFIRMED', sha256: null });
  });

  it('certifies only the saved proof and keeps a cancelled proof available for another review', async () => {
    const { service, documentExporter, repository, snapshotState } = setup();
    await appointCertifiers(service);
    const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[0]!;
    for (const signer of book.requiredSigners)
      await service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: signer.appointmentId,
        statement: 'Checked',
      });
    const input = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      officialName: 'Chair',
      statement: 'Reviewed edition',
    };
    documentExporter.savePdf.mockResolvedValueOnce({ status: 'CANCELLED' });
    const proof = (await service.prepareBookPdf(input)).books[0]!.pdfProof!;
    expect(proof.reviewSavedAt).toBeNull();
    await expect(service.finalizeBook({ ...input, pdfSha256: proof.sha256 })).rejects.toThrow('matching PDF proof');
    const review = (await service.prepareBookPdf(input)).books[0]!.pdfProof!;
    expect(review.sha256).toBe(proof.sha256);
    expect(review.reviewSavedAt).not.toBeNull();
    await expect(service.finalizeBook({ ...input, pdfSha256: '0'.repeat(64) })).rejects.toThrow('matching PDF proof');
    await expect(service.finalizeBook({ ...input, statement: 'Different', pdfSha256: proof.sha256 })).rejects.toThrow(
      'matching PDF proof',
    );
    snapshotState.revision = 'c'.repeat(64);
    await expect(service.finalizeBook({ ...input, pdfSha256: proof.sha256 })).rejects.toThrow(
      'does not match the current result revision',
    );
    snapshotState.revision = SNAPSHOT_REVISION;
    expect(repository.findFinalization(book.id)).toBeNull();
    await service.finalizeBook({ ...input, pdfSha256: proof.sha256 });
    await service.exportBook(book.id, 'PDF');
    expect(documentExporter.renderPdf).toHaveBeenCalledTimes(1);
    expect(documentExporter.savePdf.mock.calls.map(([bytes]) => bytes)).toEqual(
      Array(3).fill(repository.findPdfProof(book.id)!.bytes),
    );
  });

  it('migrates previous certified editions with their original export receipts and no attested PDF', async () => {
    const { service, documentExporter, repository: repo } = setup('COMPETING', [], undefined, 96);
    const db = database!;
    const bookId = crypto.randomUUID(),
      saved = new Date('2026-09-02T15:00:00Z').toISOString();
    db.prepare('INSERT INTO results_book_versions VALUES (?, ?, 7, ?, ?, ?, ?, ?, ?)').run(
      bookId,
      CHAMPIONSHIP_ID,
      SNAPSHOT_REVISION,
      '{}',
      '[]',
      '[]',
      'Registrar',
      saved,
    );
    db.prepare('INSERT INTO results_book_finalizations VALUES (?, ?, ?, ?, ?, ?)').run(
      crypto.randomUUID(),
      bookId,
      SNAPSHOT_REVISION,
      'Old review',
      'Chair',
      saved,
    );
    const receipt = crypto.randomUUID();
    db.prepare("INSERT INTO results_book_exports VALUES (?, ?, 'PDF', ?, 'SUCCEEDED', NULL, ?)").run(
      receipt,
      bookId,
      saved,
      SNAPSHOT_REVISION,
    );
    new MigrationRunner(db).run(allMigrations);
    expect(repo.findFinalization(bookId)).toMatchObject({ officialName: 'Chair', pdfSha256: null });
    expect(repo.findPdfProof(bookId)).toBeNull();
    expect(repo.findBookSummaries(CHAMPIONSHIP_ID)).toMatchObject([
      {
        id: bookId,
        versionNumber: 7,
        exports: [{ id: receipt, status: 'SUCCEEDED', purpose: 'DISTRIBUTION', sha256: SNAPSHOT_REVISION }],
      },
    ]);
    await expect(service.exportBook(bookId, 'PDF')).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(documentExporter.export).toHaveBeenCalledWith(
      expect.objectContaining({
        resultsCertification: expect.objectContaining({ finalizedAt: saved, finalizedBy: 'Chair' }),
      }),
      'PDF',
      'official-results-book-v7.pdf',
      expect.any(Function),
    );
    expect(documentExporter.savePdf).not.toHaveBeenCalled();
    const next = crypto.randomUUID();
    repo.reserveBook(next, CHAMPIONSHIP_ID, 'Recorder', new Date());
    expect(db.prepare('SELECT version_number FROM results_book_reservations WHERE id=?').get(next)).toEqual({
      version_number: 8,
    });
  });

  it('numbers and lists book versions within each championship', async () => {
    const { service } = setup();
    const otherId = crypto.randomUUID();
    database!
      .prepare('INSERT INTO championships (id, name, date, venue) VALUES (?, ?, ?, ?)')
      .run(otherId, 'Autumn Cup', '2026-10-01', 'Other venue');

    const first = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[0]!;
    const other = await service.generateBook(otherId, 'Recorder');
    const revised = await service.generateBook(CHAMPIONSHIP_ID, 'Recorder');

    expect(other.books).toMatchObject([{ championshipId: otherId, versionNumber: 1 }]);
    expect(revised.books).toMatchObject([
      { championshipId: CHAMPIONSHIP_ID, id: first.id, versionNumber: 1 },
      { championshipId: CHAMPIONSHIP_ID, versionNumber: 2 },
    ]);
  });

  it('rejects a stored finalization with an empty date when listing books', async () => {
    const { service, repository } = setup();
    const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[0]!;
    const insert = database!.prepare(
      `INSERT INTO results_book_finalizations (id, book_id, source_hash, statement, official_name, finalized_at, pdf_sha256)
       VALUES (?, ?, ?, 'Approved', 'Recorder', '', ?)`,
    );
    expect(() => insert.run(crypto.randomUUID(), book.id, book.sourceHash, null)).toThrow('PDF proof does not match');
    const bytes = Buffer.from('proof fixture');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const preparedAt = new Date().toISOString();
    repository.savePdfProof(
      book.id,
      { sha256, rendererDigest: 'a'.repeat(64), officialName: 'Recorder', statement: 'Approved', preparedAt },
      bytes,
    );
    repository.recordPdfReviewCopy(book.id, sha256, preparedAt);
    insert.run(crypto.randomUUID(), book.id, book.sourceHash, sha256);

    await expect(service.getWorkspace(CHAMPIONSHIP_ID)).rejects.toThrow(RangeError);
  });

  it('preserves signing identity through storage and rejects signing another official appointment', async () => {
    const actor = { id: '77777777-7777-4777-8777-777777777777', name: 'TD A' };
    const signing = new OfficialSigningPolicy({
      currentActor: () => actor,
      authenticationRequired: () => true,
      findActiveAccount: (id) => (id === actor.id ? actor : null),
    });
    const { service, repository, written, documentExporter } = setup('COMPETING', [], signing);
    await service.appointOfficial({
      championshipId: CHAMPIONSHIP_ID,
      role: 'TECHNICAL_DELEGATE',
      officialName: 'Ignored client name',
      officialActorId: actor.id,
      statement: 'Appointment',
      recordedBy: 'Administrator',
    });
    await service.appointOfficial({
      championshipId: CHAMPIONSHIP_ID,
      role: 'RTS_JURY_CHAIR',
      officialName: 'RTS Chair',
      statement: 'Appointment',
      recordedBy: 'Administrator',
    });
    const workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Recorder');
    const book = workspace.books[0]!;
    const delegate = book.requiredSigners.find((signer) => signer.role === 'TECHNICAL_DELEGATE')!;
    const chair = book.requiredSigners.find((signer) => signer.role === 'RTS_JURY_CHAIR')!;
    expect(delegate).toMatchObject({ officialName: actor.name, officialActorId: actor.id });
    await expect(
      service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: chair.appointmentId,
        statement: 'Approve',
      }),
    ).rejects.toThrow('Link this official');
    expect(repository.findSignatures(book.id)).toHaveLength(0);
    await service.signBook({
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      appointmentId: delegate.appointmentId,
      statement: 'Approve',
    });
    await expect(
      service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: chair.appointmentId,
        statement: 'Approve',
        method: 'EXTERNAL',
      }),
    ).rejects.toThrow('evidence');
    const signed = await service.signBook({
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      appointmentId: chair.appointmentId,
      statement: 'Paper signed by chair',
      method: 'EXTERNAL',
      evidenceReference: 'Cabinet 2 / form 5',
    });
    expect(signed.books[0]!.signatures.map((signature) => signature.signingEvidence)).toEqual([
      { method: 'AUTHENTICATED', actorId: actor.id, recordedBy: actor.name, evidenceReference: null },
      { method: 'EXTERNAL', actorId: actor.id, recordedBy: actor.name, evidenceReference: 'Cabinet 2 / form 5' },
    ]);
    expect(() => database!.prepare('UPDATE results_book_signatures SET signing_evidence_json = NULL').run()).toThrow();
    await certify(service, {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      officialName: actor.name,
      statement: 'Checked',
    });
    await service.exportBook(book.id, 'HTML');
    await service.exportBook(book.id, 'JSON');
    const publicDocument = JSON.parse(written.content);
    for (const document of [
      publicDocument,
      documentExporter.renderPdf.mock.calls[0]![0],
      documentExporter.export.mock.calls[0]![0],
    ]) {
      expect(JSON.stringify(document)).not.toContain('Cabinet 2 / form 5');
      expect(JSON.stringify(document)).not.toContain(actor.id);
      expect(JSON.stringify(document)).not.toContain('recordedBy');
    }
    expect(publicDocument.resultsCertification.signatures[1]).toMatchObject({
      officialName: 'RTS Chair',
      signingEvidence: { method: 'EXTERNAL' },
    });
    const notice = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      id: crypto.randomUUID(),
      audience: 'Press by email',
      noticeReference: 'Correction 44',
      recoveryLimits: 'Forwarded copies inaccessible',
      notifiedAt: '2026-09-02T06:59:00.000Z',
      recordedBy: 'Untrusted screen label',
    };
    await expect(service.recordCorrectionNotice(notice, actor)).rejects.toThrow('Withdraw');
    await service.withdrawBook({
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      issuedBy: actor.name,
      evidenceReference: 'Order A',
      reason: 'Replace edition',
    });
    await service.recordCorrectionNotice(notice, actor);
    const replay = await service.recordCorrectionNotice(notice, actor);
    expect(replay.books[0]!.correctionNotices).toMatchObject([
      { recordedBy: actor.name, recoveryLimits: notice.recoveryLimits },
    ]);
    await expect(service.recordCorrectionNotice({ ...notice, audience: 'Other' }, actor)).rejects.toThrow(
      'different details',
    );
    await expect(
      service.recordCorrectionNotice(
        { ...notice, id: crypto.randomUUID(), notifiedAt: '2026-09-03T00:00:00.000Z' },
        actor,
      ),
    ).rejects.toThrow('after notice');
    expect(JSON.stringify(service.getPublicationStatus(book.id))).not.toContain('Correction 44');
    expect(() => database!.exec('DELETE FROM results_book_correction_notices')).toThrow('append-only');
    expect(() => database!.exec('UPDATE results_book_pdf_proofs SET public_projection = 0')).toThrow('Immutable');
    const stored = repository.findSignatures(book.id);
    expect(stored[0]!.signingEvidence?.actorId).toBe(actor.id);
  });

  it('requires new signatures when a signed appointment is revoked and recreated with the same name', async () => {
    const { service } = setup();
    await appointCertifiers(service);
    const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[0]!;
    expect(book.signerAppointmentsCurrent).toBe(true);
    for (const signer of book.requiredSigners)
      await service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: signer.appointmentId,
        statement: 'Checked',
      });
    const delegate = book.requiredSigners.find((signer) => signer.role === 'TECHNICAL_DELEGATE')!;
    const revoked = await service.revokeOfficial({
      championshipId: CHAMPIONSHIP_ID,
      appointmentId: delegate.appointmentId,
      statement: 'Reassigned',
      recordedBy: 'Administrator',
    });
    expect(revoked.books[0]?.signerAppointmentsCurrent).toBe(false);
    const reappointed = await service.appointOfficial({
      championshipId: CHAMPIONSHIP_ID,
      role: delegate.role,
      officialName: delegate.officialName,
      statement: 'New appointment',
      recordedBy: 'Administrator',
    });
    expect(reappointed.books[0]).toMatchObject({
      signerAppointmentsCurrent: false,
      signatures: revoked.books[0]!.signatures,
      findings: book.findings,
    });
    await expect(
      service.finalizeBook({
        pdfSha256: SNAPSHOT_REVISION,
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        officialName: 'RTS Chair',
        statement: 'Checked',
      }),
    ).rejects.toThrow('Official appointments changed');
  });

  it('requires a new version when source data changes after signatures', async () => {
    const { service } = setup();
    let workspace = await appointCertifiers(service);
    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    const book = workspace.books[0]!;
    for (const signer of book.requiredSigners) {
      await service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: signer.appointmentId,
        statement: 'I certify this Results Book version',
      });
    }
    database!.prepare('UPDATE participants SET start_number = ? WHERE id = ?').run('202', PARTICIPANT_ID);

    await expect(
      service.finalizeBook({
        pdfSha256: SNAPSHOT_REVISION,
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        officialName: 'Results Officer A',
        statement: 'Required contents and signatures verified',
      }),
    ).rejects.toThrow('source data changed');
  });

  it('refuses signatures, PDF proofs and certification that do not follow the edition', async () => {
    const { service, documentExporter, snapshotState, repository } = setup();
    const unappointed = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[0]!;
    const { officials } = await appointCertifiers(service);
    const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[1]!;
    const input = { championshipId: CHAMPIONSHIP_ID, bookId: book.id, officialName: 'Chair', statement: 'Certified' };
    const sign = (appointmentId: string, bookId = book.id) =>
      service.signBook({ championshipId: CHAMPIONSHIP_ID, bookId, appointmentId, statement: 'Checked' });
    const [delegate, chair] = book.requiredSigners;
    expect(book.requiredSigners).toEqual(
      officials.map(({ appointmentId, role, officialName }) => ({
        appointmentId,
        role,
        officialName,
        officialActorId: null,
      })),
    );
    await expect(service.prepareBookPdf({ ...input, bookId: unappointed.id })).rejects.toThrow(
      'Resolve Results Book findings: No active Technical Delegate is appointed; No active Jury Chairman is appointed',
    );
    await expect(sign(delegate!.appointmentId, crypto.randomUUID())).rejects.toThrow('Results Book not found');
    await expect(sign(crypto.randomUUID())).rejects.toThrow(
      'This appointment is not an authorized signer for this Results Book version',
    );
    await sign(delegate!.appointmentId);
    await expect(sign(delegate!.appointmentId)).rejects.toThrow(
      'This official already signed this Results Book version',
    );
    await expect(service.prepareBookPdf(input)).rejects.toThrow('Missing certification signatures: RTS Chair A');
    await sign(chair!.appointmentId);
    const claim = (
      await service.createRecordClaim({
        championshipId: CHAMPIONSHIP_ID,
        resultId: RESULT_ID,
        resultScope: 'QUALIFICATION',
        code: 'QWR',
        resultBasis: 'QUALIFICATION_OR_ELIMINATION',
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: false,
        claimedBy: 'RTS Officer A',
        achievedAt: '2026-09-02T05:30:00.000Z',
      })
    ).recordClaims[0]!;
    await expect(service.prepareBookPdf(input)).rejects.toThrow(
      'Resolve all open record claims before certifying the Results Book',
    );
    await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'VOID',
      statement: 'Withdrawn by the claimant',
      officialName: 'RTS Officer A',
    });
    snapshotState.publicationIssues = ['Protest pending'];
    await expect(service.prepareBookPdf(input)).rejects.toThrow(
      'Resolve current Results Book findings: Event 10m Air Rifle Women result projection is unavailable: Official result has current publication blockers: Protest pending',
    );
    snapshotState.publicationIssues = [];
    documentExporter.savePdf.mockResolvedValueOnce({
      status: 'COMPLETED',
      path: 'review.pdf',
      fileName: 'review.pdf',
      sizeBytes: 1,
      sha256: '0'.repeat(64),
    });
    await expect(service.prepareBookPdf(input)).rejects.toThrow('Saved PDF differs from the proof');
    expect(repository.findBookSummaries(CHAMPIONSHIP_ID)[1]!.exports).toMatchObject([
      { format: 'PDF', purpose: 'REVIEW', status: 'FAILED', sha256: null },
    ]);
    await expect(service.prepareBookPdf({ ...input, statement: 'Another statement' })).rejects.toThrow(
      'This edition already has a different PDF proof. Review that proof or generate a new edition.',
    );
    await certify(service, input);
    await expect(sign(chair!.appointmentId)).rejects.toThrow('A certified Results Book cannot receive more signatures');
    await expect(service.prepareBookPdf(input)).rejects.toThrow('This Results Book is already certified');
    const revised = (await service.generateBook(CHAMPIONSHIP_ID, 'Recorder')).books[2]!;
    await service.revokeOfficial({
      championshipId: CHAMPIONSHIP_ID,
      appointmentId: chair!.appointmentId,
      statement: 'Reassigned',
      recordedBy: 'Administrator',
    });
    await expect(sign(chair!.appointmentId, revised.id)).rejects.toThrow(
      'The selected signer appointment is no longer active; generate a revised Results Book',
    );
    await expect(service.exportBook(crypto.randomUUID())).rejects.toThrow('Results Book not found');
  });
});
