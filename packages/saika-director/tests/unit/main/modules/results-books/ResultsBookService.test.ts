import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OfficialSigningPolicy } from '@/main/modules/official-signing';
import { SqliteResultsBookSource } from '@/main/modules/results-books/infra/SqliteResultsBookSource';

import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';
import {
  appointCertifiers,
  certify,
  CHAMPIONSHIP_ID,
  EVENT_ID,
  PARTICIPANT_ID,
  RESULT_ID,
  resultsBookFixture,
  SNAPSHOT_REVISION,
} from './resultsBookFixture';

describe('ResultsBookService', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function setup(...args: Parameters<typeof resultsBookFixture>) {
    const fixture = resultsBookFixture(...args);
    database = fixture.database;
    return fixture;
  }

  it('preserves the reservation of an edition whose source could not be collected', async () => {
    const { service } = setup();
    const build = vi.spyOn(SqliteResultsBookSource.prototype, 'build').mockImplementationOnce(() => {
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

  it("tracks the recipient's receipt and adoption separately from saving a certified export", async () => {
    const { service, repository } = setup();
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

    await service.exportBook(book.id, 'JSON');
    const transferId = crypto.randomUUID(),
      actor = { id: crypto.randomUUID(), name: 'Office clerk' };
    const attempt = repository
      .findBookSummaries(CHAMPIONSHIP_ID)[0]!
      .exports.find((x) => x.purpose === 'DISTRIBUTION')!;
    const facts = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      exportId: attempt.id,
      transferId,
      recipientSystem: 'Regional records archive',
      sha256: attempt.sha256!,
      occurredAt: '2026-09-02T07:00:00.000Z',
    };
    const sent = { ...facts, id: transferId, event: 'DISPATCHED' as const, reference: 'Outgoing register 1' };
    const received = { ...facts, id: crypto.randomUUID(), event: 'RECEIVED' as const, reference: 'Receiver receipt 1' };
    const adopted = { ...facts, id: crypto.randomUUID(), event: 'ADOPTED' as const, reference: 'Receiver adoption 1' };
    const events = () =>
      repository.findBookSummaries(CHAMPIONSHIP_ID)[0]!.exports.find((x) => x.id === attempt.id)!.transferEvents;
    await expect(service.recordTransferEvent(received, actor)).rejects.toThrow('dispatch');
    await expect(service.recordTransferEvent({ ...sent, sha256: '0'.repeat(64) }, actor)).rejects.toThrow('digest');
    await service.recordTransferEvent(sent, actor);
    await service.recordTransferEvent(sent, actor);
    expect(events()?.map((e) => e.event)).toEqual(['DISPATCHED']);
    await expect(service.recordTransferEvent(adopted, actor)).rejects.toThrow('receipt');
    await expect(
      service.recordTransferEvent({ ...received, recipientSystem: 'Unrelated receiver' }, actor),
    ).rejects.toThrow('recipient');
    await service.recordTransferEvent(received, actor);
    await service.recordTransferEvent(adopted, actor);
    await expect(
      service.recordTransferEvent({ ...adopted, reference: 'Conflicting reference' }, actor),
    ).rejects.toThrow('different');
    const correction = { ...facts, id: crypto.randomUUID(), event: 'CORRECTION_SENT' as const, reference: 'Notice 1' };
    await expect(service.recordTransferEvent(correction, actor)).rejects.toThrow('edition');
    await service.withdrawBook({
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      issuedBy: 'Chair',
      evidenceReference: 'Withdrawal record 1',
      reason: 'Replaced',
      recordedBy: actor.name,
    });
    await service.recordTransferEvent(correction, actor);
    expect(events()?.map((e) => [e.event, e.publicationStatus])).toEqual([
      ['DISPATCHED', 'CURRENT'],
      ['RECEIVED', 'CURRENT'],
      ['ADOPTED', 'CURRENT'],
      ['CORRECTION_SENT', 'WITHDRAWN'],
    ]);
  });

  it('preserves the documented award and requires a certified later edition for follow-up', async () => {
    const { service } = setup();
    await appointCertifiers(service);
    const publish = async () => {
      const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books.at(-1)!;
      for (const signer of book.requiredSigners)
        await service.signBook({
          championshipId: CHAMPIONSHIP_ID,
          bookId: book.id,
          appointmentId: signer.appointmentId,
          statement: 'Reviewed',
        });
      await certify(service, {
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        officialName: 'Chair',
        statement: 'Certified',
      });
      return book;
    };
    const first = await publish();
    const actor = { id: crypto.randomUUID(), name: 'Awards clerk' };
    const facts = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: first.id,
      occurredAt: '2026-09-02T07:00:00.000Z',
      reference: 'Presentation register 1',
      id: crypto.randomUUID(),
      action: {
        kind: 'PRESENTED' as const,
        recipient: 'Aiko Sato',
        award: 'First place certificate',
        sourceResultId: RESULT_ID,
      },
    };
    await expect(
      service.recordAward(
        {
          ...facts,
          id: crypto.randomUUID(),
          action: { ...facts.action, sourceResultId: crypto.randomUUID() },
        },
        actor,
      ),
    ).rejects.toThrow('certified edition');
    await service.recordAward(facts, actor);
    await service.recordAward(facts, actor);
    await expect(service.recordAward({ ...facts, reference: 'Another register' }, actor)).rejects.toThrow('different');
    const follow = {
      ...facts,
      reference: 'Awards committee minute 2',
      id: crypto.randomUUID(),
      action: {
        kind: 'FOLLOW_UP' as const,
        presentationId: facts.id,
        revisedBookId: first.id,
        disposition: 'Certificate replaced under the documented decision',
      },
    };
    await expect(service.recordAward(follow, actor)).rejects.toThrow('later certified');
    database!.prepare('UPDATE results SET total_score=total_score+1 WHERE id=?').run(RESULT_ID);
    const revised = await publish();
    expect(revised.sourceHash).not.toBe(first.sourceHash);
    const followUp = { ...follow, action: { ...follow.action, revisedBookId: revised.id } };
    await expect(
      service.recordAward({ ...followUp, action: { ...followUp.action, presentationId: crypto.randomUUID() } }, actor),
    ).rejects.toThrow('presentation');
    const workspace = await service.recordAward(followUp, actor);
    const comparison = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: first.id,
      revisedBookId: revised.id,
      presentationId: facts.id,
    };
    expect(service.reviewAward(comparison)).toMatchObject({
      state: 'RESULT_CHANGED',
      original: { resultId: RESULT_ID, totalScore: 632.4 },
      revised: [{ resultId: RESULT_ID, totalScore: 633.4 }],
      rosterRequests: [],
      corrections: [],
    });
    expect(() => service.reviewAward({ ...comparison, revisedBookId: first.id })).toThrow('certified original');
    expect(() => service.reviewAward({ ...comparison, presentationId: followUp.id })).toThrow('presentation');
    const unlinked = {
      ...facts,
      id: crypto.randomUUID(),
      action: { kind: 'PRESENTED' as const, recipient: 'Aiko Sato', award: 'Club certificate' },
    };
    await service.recordAward(unlinked, actor);
    expect(service.reviewAward({ ...comparison, presentationId: unlinked.id })).toMatchObject({
      state: 'ORIGINAL_RESULT_UNIDENTIFIED',
      original: null,
      revised: [],
    });
    expect(workspace.books[0]?.awards).toMatchObject([
      { id: facts.id, action: facts.action, reference: facts.reference, recorderActorId: actor.id },
      { id: followUp.id, action: followUp.action, reference: followUp.reference, recorderActorId: actor.id },
    ]);
    expect(workspace.books[1]?.awards).toEqual([]);
    expect(workspace.books[0]?.correctionNotices).toEqual([]);
    expect(service.getPublicationStatus(first.id).headPublicationId).toBe(revised.id);
  });

  it('keeps independent export outcomes on the certified input, including an unconfirmed file write', async () => {
    const { service, repository, files, documentExporter } = setup();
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
    vi.mocked(files.chooseResultsBookDestination).mockResolvedValueOnce(null);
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
    expect(files.writeUtf8Atomic).toHaveBeenCalledTimes(1);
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

  it('withdraws the signed edition once and withholds every official download while preserving the proof', async () => {
    const { service, repository, files, documentExporter } = setup();
    await appointCertifiers(service);
    const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books[0]!;
    const decision = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      issuedBy: 'Review panel',
      evidenceReference: 'Signed order 19',
      reason: 'Replace the published roster',
      recordedBy: 'Registrar',
    };
    await expect(service.withdrawBook(decision)).rejects.toThrow('certified');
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
      statement: 'Approved',
    });
    const proof = repository.findPdfProof(book.id)!;
    const certified = repository.findFinalization(book.id);
    let allowSave!: (path: string) => void;
    vi.mocked(files.chooseResultsBookDestination).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          allowSave = resolve;
        }),
    );
    const replaceFile = vi.fn();
    vi.mocked(files.writeUtf8Atomic).mockImplementationOnce(async (_path, _content, commit) => {
      if (!commit) throw new Error('Official export must verify the edition before replacing the file');
      commit(replaceFile);
    });
    const pendingExport = service.exportBook(book.id, 'JSON');
    const withdrawn = await service.withdrawBook(decision);
    expect(withdrawn.currentBookId).toBeNull();
    expect(withdrawn.books[0]).toMatchObject({
      status: 'WITHDRAWN',
      withdrawal: {
        reason: decision.reason,
        issuedBy: decision.issuedBy,
        recordedBy: decision.recordedBy,
        evidenceReference: decision.evidenceReference,
      },
    });
    await service.withdrawBook(decision);
    await expect(service.withdrawBook({ ...decision, reason: 'Another order' })).rejects.toThrow('already withdrawn');
    for (const format of ['HTML', 'JSON', 'PDF'] as const)
      await expect(service.exportBook(book.id, format)).rejects.toThrow('withdrawn');
    expect(repository.findFinalization(book.id)).toEqual(certified);
    expect(repository.findPdfProof(book.id)).toEqual(proof);
    expect(documentExporter.export).not.toHaveBeenCalled();
    expect(files.chooseResultsBookDestination).toHaveBeenCalledTimes(1);
    allowSave('selected.json');
    await expect(pendingExport).rejects.toThrow('withdrawn');
    expect(replaceFile).not.toHaveBeenCalled();
    await service.exportBook(book.id, 'PDF', 'ARCHIVE');
    expect(documentExporter.savePdf).toHaveBeenLastCalledWith(proof.bytes, 'archived-results-book-v1.pdf', undefined);
    expect(repository.findBookSummaries(CHAMPIONSHIP_ID)[0]!.exports).toMatchObject([
      { purpose: 'ARCHIVE', status: 'SUCCEEDED' },
      { purpose: 'DISTRIBUTION', status: 'FAILED' },
      { purpose: 'REVIEW', status: 'SUCCEEDED' },
    ]);
  });

  it('reports the status revision and latest public book without private withdrawal records', async () => {
    const { service } = setup();
    await appointCertifiers(service);
    async function publishEdition() {
      const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books.at(-1)!;
      expect(() => service.getPublicationStatus(book.id)).toThrow('published edition');
      for (const signer of book.requiredSigners)
        await service.signBook({
          championshipId: CHAMPIONSHIP_ID,
          bookId: book.id,
          appointmentId: signer.appointmentId,
          statement: 'Verified',
        });
      await certify(service, {
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        officialName: 'Chair',
        statement: 'Reviewed',
      });
      return book.id;
    }
    const first = await publishEdition();
    expect(service.getPublicationStatus(first)).toEqual({
      publicationId: first,
      currentStatus: 'CURRENT',
      headPublicationId: first,
      statusRevision: '1',
      confirmedAt: '2026-09-02T07:00:00.000Z',
    });
    const latest = await publishEdition();
    expect(service.getPublicationStatus(first)).toMatchObject({
      currentStatus: 'SUPERSEDED',
      headPublicationId: latest,
      statusRevision: '2',
    });
    const decision = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: latest,
      reason: 'Private reason',
      issuedBy: 'External panel',
      evidenceReference: 'Internal record',
      recordedBy: 'Recorder',
    };
    await service.withdrawBook(decision);
    const notice = service.getPublicationStatus(latest);
    expect(notice).toEqual({
      publicationId: latest,
      currentStatus: 'WITHDRAWN',
      headPublicationId: null,
      statusRevision: '3',
      confirmedAt: '2026-09-02T07:00:00.000Z',
    });
    expect(service.getPublicationStatus(first)).toMatchObject({
      currentStatus: 'SUPERSEDED',
      headPublicationId: null,
      statusRevision: '3',
    });
    await service.withdrawBook(decision);
    expect(service.getPublicationStatus(latest)).toEqual(notice);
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

  it('refuses award records that do not follow the certified edition and its presentation', async () => {
    const { service } = setup();
    await appointCertifiers(service);
    const publish = async () => {
      const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books.at(-1)!;
      for (const signer of book.requiredSigners)
        await service.signBook({
          championshipId: CHAMPIONSHIP_ID,
          bookId: book.id,
          appointmentId: signer.appointmentId,
          statement: 'Reviewed',
        });
      await certify(service, {
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        officialName: 'Chair',
        statement: 'Ok',
      });
      return book;
    };
    const draft = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books[0]!;
    const actor = { id: crypto.randomUUID(), name: 'Awards clerk' };
    const presented = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: draft.id,
      occurredAt: '2026-09-02T06:00:00.000Z',
      reference: 'Presentation register 1',
      id: crypto.randomUUID(),
      action: { kind: 'PRESENTED' as const, recipient: 'Aiko Sato', award: 'Gold medal', sourceResultId: RESULT_ID },
    };
    await expect(service.recordAward({ ...presented, bookId: crypto.randomUUID() }, actor)).rejects.toThrow(
      'Results Book not found',
    );
    await expect(service.recordAward({ ...presented, occurredAt: 'not a date' }, actor)).rejects.toThrow(
      'Award event time must be valid',
    );
    await expect(service.recordAward({ ...presented, occurredAt: '2026-09-02T07:00:01.000Z' }, actor)).rejects.toThrow(
      'Record the award event after it occurred',
    );
    await expect(service.recordAward(presented, null)).rejects.toThrow('Recorder name is required');
    await expect(service.recordAward(presented, actor)).rejects.toThrow('A certified original edition is required');
    const first = await publish();
    const recorded = await service.recordAward({ ...presented, bookId: first.id, recordedBy: 'Screen label' }, null);
    expect(recorded.books[1]!.awards).toEqual([
      {
        id: presented.id,
        action: presented.action,
        reference: presented.reference,
        occurredAt: presented.occurredAt,
        recordedAt: '2026-09-02T07:00:00.000Z',
        recorderActorId: null,
        recordedBy: 'Screen label',
      },
    ]);
    await expect(service.recordAward(presented, actor)).rejects.toThrow('This award record ID has different evidence');
    await expect(service.recordAward({ ...presented, bookId: first.id }, actor)).rejects.toThrow(
      'This award record ID has different evidence',
    );
    const follow = {
      ...presented,
      bookId: first.id,
      id: crypto.randomUUID(),
      occurredAt: '2026-09-02T05:59:59.000Z',
      reference: 'Awards committee minute 2',
      action: {
        kind: 'FOLLOW_UP' as const,
        presentationId: presented.id,
        revisedBookId: crypto.randomUUID(),
        disposition: 'Certificate replaced',
      },
    };
    await expect(service.recordAward(follow, actor)).rejects.toThrow('The follow-up predates the presentation');
    await expect(service.recordAward({ ...follow, occurredAt: '2026-09-02T06:30:00.000Z' }, actor)).rejects.toThrow(
      'Select a later certified edition in effect by the time of the follow-up',
    );
    const revised = await publish();
    const inEffect = { ...follow, action: { ...follow.action, revisedBookId: revised.id } };
    await expect(service.recordAward({ ...inEffect, occurredAt: '2026-09-02T06:30:00.000Z' }, actor)).rejects.toThrow(
      'Select a later certified edition in effect by the time of the follow-up',
    );
    await expect(
      service.recordAward({ ...inEffect, bookId: revised.id, occurredAt: '2026-09-02T07:00:00.000Z' }, actor),
    ).rejects.toThrow('Select a presentation recorded on this edition');
    await service.recordAward({ ...inEffect, occurredAt: '2026-09-02T07:00:00.000Z' }, actor);
    await expect(
      service.recordAward(
        {
          ...inEffect,
          id: crypto.randomUUID(),
          occurredAt: '2026-09-02T07:00:00.000Z',
          action: { ...inEffect.action, presentationId: inEffect.id },
        },
        actor,
      ),
    ).rejects.toThrow('Select a presentation recorded on this edition');
  });

  it('refuses transfer events that do not follow the saved export and its dispatch', async () => {
    const { service, repository } = setup();
    await appointCertifiers(service);
    const publish = async () => {
      const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books.at(-1)!;
      for (const signer of book.requiredSigners)
        await service.signBook({
          championshipId: CHAMPIONSHIP_ID,
          bookId: book.id,
          appointmentId: signer.appointmentId,
          statement: 'Reviewed',
        });
      await certify(service, {
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        officialName: 'Chair',
        statement: 'Ok',
      });
      return book;
    };
    const book = await publish();
    await service.exportBook(book.id, 'JSON');
    await service.exportBook(book.id, 'JSON');
    const [second, first] = repository
      .findBookSummaries(CHAMPIONSHIP_ID)[0]!
      .exports.filter((attempt) => attempt.purpose === 'DISTRIBUTION');
    const actor = { id: crypto.randomUUID(), name: 'Office clerk' };
    const transferId = crypto.randomUUID();
    const dispatch = {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      exportId: first!.id,
      transferId,
      id: transferId,
      event: 'DISPATCHED' as const,
      recipientSystem: 'Regional records archive',
      reference: 'Outgoing register 1',
      sha256: first!.sha256!,
      occurredAt: '2026-09-02T07:00:00.000Z',
    };
    await expect(service.recordTransferEvent({ ...dispatch, bookId: crypto.randomUUID() }, actor)).rejects.toThrow(
      'Results Book not found',
    );
    await expect(service.recordTransferEvent({ ...dispatch, occurredAt: 'x' }, actor)).rejects.toThrow(
      'Transfer event time must be valid',
    );
    await expect(
      service.recordTransferEvent({ ...dispatch, occurredAt: '2026-09-02T07:00:01.000Z' }, actor),
    ).rejects.toThrow('Record the transfer event after it occurred');
    await expect(service.recordTransferEvent({ ...dispatch, reference: ' ' }, actor)).rejects.toThrow(
      'Transfer evidence reference is required',
    );
    await expect(service.recordTransferEvent({ ...dispatch, recipientSystem: ' ' }, actor)).rejects.toThrow(
      'Recipient system is required',
    );
    await expect(service.recordTransferEvent(dispatch, null)).rejects.toThrow('Recorder name is required');
    await expect(service.recordTransferEvent({ ...dispatch, exportId: crypto.randomUUID() }, actor)).rejects.toThrow(
      'A saved distribution export with the matching digest is required',
    );
    await expect(service.recordTransferEvent({ ...dispatch, id: crypto.randomUUID() }, actor)).rejects.toThrow(
      'Record a dispatch of the current saved edition with its transfer ID',
    );
    await expect(
      service.recordTransferEvent({ ...dispatch, occurredAt: '2026-09-02T06:59:59.000Z' }, actor),
    ).rejects.toThrow('Record a dispatch of the current saved edition with its transfer ID');
    await service.recordTransferEvent({ ...dispatch, reference: ' Outgoing register 1 ' }, actor);
    const receipt = { ...dispatch, id: crypto.randomUUID(), event: 'RECEIVED' as const, reference: 'Receipt 1' };
    await expect(
      service.recordTransferEvent({ ...receipt, occurredAt: '2026-09-02T06:59:59.000Z' }, actor),
    ).rejects.toThrow('The event predates the dispatch');
    await expect(service.recordTransferEvent({ ...receipt, exportId: second!.id }, actor)).rejects.toThrow(
      'The export or recipient differs from the dispatch',
    );
    await expect(service.recordTransferEvent({ ...receipt, transferId: crypto.randomUUID() }, actor)).rejects.toThrow(
      'Record the dispatch first',
    );
    await expect(service.recordTransferEvent({ ...receipt, transferId: receipt.id }, actor)).rejects.toThrow(
      'Record the dispatch first',
    );
    await expect(service.recordTransferEvent({ ...dispatch, recordedBy: 'Other' }, null)).rejects.toThrow(
      'This transfer event ID has different evidence',
    );
    await service.recordTransferEvent(receipt, actor);
    await publish();
    const superseded = { ...dispatch, transferId: crypto.randomUUID() };
    await expect(service.recordTransferEvent({ ...superseded, id: superseded.transferId }, actor)).rejects.toThrow(
      'Record a dispatch of the current saved edition with its transfer ID',
    );
    const workspace = await service.recordTransferEvent(
      { ...receipt, id: crypto.randomUUID(), event: 'CORRECTION_SENT', reference: 'Notice 1' },
      actor,
    );
    expect(workspace.books[0]!.exports.find((attempt) => attempt.id === first!.id)!.transferEvents).toMatchObject([
      { event: 'DISPATCHED', reference: 'Outgoing register 1', publicationStatus: 'CURRENT', statusRevision: '1' },
      { event: 'RECEIVED', recorderActorId: actor.id, recordedBy: actor.name, headPublicationId: book.id },
      { event: 'CORRECTION_SENT', publicationStatus: 'SUPERSEDED', statusRevision: '2' },
    ]);
  });

  it('compares a presented result with each kind of later edition and lists the related cases', async () => {
    const { service, repository } = setup();
    await appointCertifiers(service);
    const book = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books[0]!;
    for (const signer of book.requiredSigners)
      await service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: signer.appointmentId,
        statement: 'Reviewed',
      });
    await certify(service, {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      officialName: 'Chair',
      statement: 'Ok',
    });
    const presentationId = crypto.randomUUID();
    await service.recordAward(
      {
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        id: presentationId,
        occurredAt: '2026-09-02T07:00:00.000Z',
        reference: 'Presentation register 1',
        action: { kind: 'PRESENTED', recipient: 'Aiko Sato', award: 'Gold medal', sourceResultId: RESULT_ID },
      },
      { id: crypto.randomUUID(), name: 'Awards clerk' },
    );
    const content = JSON.parse(repository.findBookById(book.id)!.contentJson);
    const edition = (
      change: (event: { snapshotRevision: string; results: Array<Record<string, unknown>> }) => void,
    ) => {
      const revised = structuredClone(content);
      change(revised.finalResults[0]);
      const id = crypto.randomUUID();
      repository.reserveBook(id, CHAMPIONSHIP_ID, 'Registrar', new Date('2026-09-02T07:00:00.000Z'));
      repository.appendBook({
        id,
        sourceHash: 'd'.repeat(64),
        contentJson: JSON.stringify(revised),
        findings: [],
        requiredSigners: [],
      });
      return service.reviewAward({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        revisedBookId: id,
        presentationId,
      });
    };
    const otherResultId = '88888888-8888-4888-8888-888888888888';
    const unchanged = edition(() => undefined);
    const rowDigest = createHash('sha256').update(JSON.stringify(content.finalResults[0].results[0])).digest('hex');
    expect(unchanged).toEqual({
      presentationId,
      originalEdition: { bookId: book.id, version: 1, sourceHash: book.sourceHash, certified: true },
      revisedEdition: { bookId: expect.any(String), version: 2, sourceHash: 'd'.repeat(64), certified: false },
      state: 'RESULT_UNCHANGED',
      original: {
        eventId: EVENT_ID,
        scope: 'QUALIFICATION',
        snapshotRevision: SNAPSHOT_REVISION,
        participantId: PARTICIPANT_ID,
        resultId: RESULT_ID,
        subjectKind: 'INDIVIDUAL',
        name: 'Aiko Sato',
        rank: 1,
        totalScore: 632.4,
        classificationCode: null,
        entryStatus: 'COMPETING',
        rowDigest,
      },
      revised: [expect.objectContaining({ resultId: RESULT_ID, rowDigest })],
      corrections: [],
      rosterRequests: [],
    });
    expect(edition((event) => (event.snapshotRevision = 'c'.repeat(64))).state).toBe('RESULT_SOURCE_CHANGED');
    expect(edition((event) => (event.results[0]!.resultId = otherResultId)).state).toBe('RESULT_REPLACED');
    expect(edition((event) => (event.results = [])).state).toBe('RESULT_MISSING');
    const ambiguous = edition((event) => event.results.push({ ...event.results[0], resultId: otherResultId }));
    expect(ambiguous.state).toBe('RESULT_AMBIGUOUS');
    expect(ambiguous.revised.map((row) => row.resultId)).toEqual([RESULT_ID, otherResultId]);
    const insertCorrection = database!.prepare(
      `INSERT INTO score_corrections (id, event_id, participant_id, relay_number, result_scope, snapshot_json)
       VALUES (?, ?, ?, 1, ?, ?)`,
    );
    const correction = (id: string, resultId: string, scope = 'QUALIFICATION') =>
      insertCorrection.run(
        id,
        EVENT_ID,
        PARTICIPANT_ID,
        scope,
        JSON.stringify({
          request: { caseId: `case-${id}`, decisionId: `decision-${id}`, resultId },
          recordedAt: '2026-09-02T06:30:00.000Z',
        }),
      );
    const [applied, withdrawn, replaced] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    correction(applied, RESULT_ID);
    correction(withdrawn, RESULT_ID);
    correction(replaced, otherResultId);
    correction(crypto.randomUUID(), crypto.randomUUID());
    correction(crypto.randomUUID(), RESULT_ID, 'FINAL');
    database!
      .prepare('INSERT INTO score_correction_withdrawals (id, application_id, snapshot_json) VALUES (?, ?, ?)')
      .run(crypto.randomUUID(), withdrawn, '{}');
    database!.pragma('foreign_keys = OFF');
    const insertRequest = database!.prepare(
      'INSERT INTO team_roster_requests (case_id, event_id, team_id, base_revision, payload_json) VALUES (?, ?, ?, ?, ?)',
    );
    const request = (caseId: string, teamId: string, filed: string[], proposed: string[], eventId = EVENT_ID) =>
      insertRequest.run(
        caseId,
        eventId,
        teamId,
        3,
        JSON.stringify({
          request: { expectedDigest: `digest-${caseId}`, receivedAt: '2026-09-02T06:45:00.000Z' },
          basis: {
            filed: filed.map((participantId) => ({ participantId })),
            proposed: proposed.map((participantId) => ({ participantId })),
          },
        }),
      );
    request('case-listed', 'JPN-A', [PARTICIPANT_ID], []);
    request('case-proposed', 'JPN-B', [], [PARTICIPANT_ID]);
    request('case-unrelated', 'JPN-C', [crypto.randomUUID()], []);
    request('case-other-event', 'JPN-D', [PARTICIPANT_ID], [], crypto.randomUUID());
    request('case-team', PARTICIPANT_ID, [], []);
    database!.pragma('foreign_keys = ON');
    const replacement = edition((event) => (event.results[0]!.resultId = otherResultId));
    expect(replacement.corrections).toEqual([
      {
        applicationId: applied,
        caseId: `case-${applied}`,
        decisionId: `decision-${applied}`,
        recordedAt: '2026-09-02T06:30:00.000Z',
        withdrawn: false,
      },
      expect.objectContaining({ applicationId: withdrawn, withdrawn: true }),
      expect.objectContaining({ applicationId: replaced, withdrawn: false }),
    ]);
    expect(replacement.rosterRequests).toEqual([
      {
        caseId: 'case-listed',
        teamId: 'JPN-A',
        rosterRevision: 3,
        rosterDigest: 'digest-case-listed',
        receivedAt: '2026-09-02T06:45:00.000Z',
        previouslyListed: true,
        proposed: false,
      },
      expect.objectContaining({ caseId: 'case-proposed', previouslyListed: false, proposed: true }),
    ]);
  });
});
