import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SqliteParticipantRosterRequests } from '@/main/modules/adjudication-cases/infra/SqliteParticipantRosterRequests';
import { SqliteBookAwardReviewRecords } from '@/main/modules/results-books/infra/SqliteBookAwardReviewRecords';
import { SqliteAppliedScoreCorrections } from '@/main/modules/score-corrections/infra/SqliteAppliedScoreCorrections';
import { awardReview } from '@/shared/ipc/contracts/bookAwardReview.schema';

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

describe('ResultsBookDistributionRegister', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function setup(...args: Parameters<typeof resultsBookFixture>) {
    const fixture = resultsBookFixture(...args);
    database = fixture.database;
    return fixture;
  }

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

  it('withdraws the signed edition once and withholds every official download while preserving the proof', async () => {
    const { service, repository, documentExporter } = setup();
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
    let allowSave!: () => void;
    const saveChosen = new Promise<void>((resolve) => {
      allowSave = resolve;
    });
    const replaceFile = vi.fn();
    documentExporter.export.mockImplementationOnce(async (_document, _format, fileName, commit) => {
      await saveChosen;
      if (!commit) throw new Error('Official export must verify the edition before replacing the file');
      commit(replaceFile);
      return { status: 'COMPLETED', path: fileName, fileName, sizeBytes: 1, sha256: 'c'.repeat(64) };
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
    // Only the export already waiting for its save location reached the exporter.
    expect(documentExporter.export).toHaveBeenCalledTimes(1);
    allowSave();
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
    // A Mixed Team pair's review also lists its own team's requests; a Final row its Final corrections.
    const records = new SqliteBookAwardReviewRecords(
      database!,
      new SqliteAppliedScoreCorrections(database!),
      new SqliteParticipantRosterRequests(database!),
    );
    expect(records.rosterRequests({ ...replacement.original!, subjectKind: 'MIXED_TEAM' })).toEqual([
      expect.objectContaining({ caseId: 'case-listed', previouslyListed: true, proposed: false }),
      expect.objectContaining({ caseId: 'case-proposed', previouslyListed: false, proposed: true }),
      {
        caseId: 'case-team',
        teamId: PARTICIPANT_ID,
        rosterRevision: 3,
        rosterDigest: 'digest-case-team',
        receivedAt: '2026-09-02T06:45:00.000Z',
        previouslyListed: false,
        proposed: false,
      },
    ]);
    expect(records.corrections({ ...replacement.original!, scope: 'FINAL' }, [RESULT_ID, otherResultId])).toEqual([
      {
        applicationId: expect.any(String),
        caseId: expect.stringMatching(/^case-/),
        decisionId: expect.stringMatching(/^decision-/),
        recordedAt: '2026-09-02T06:30:00.000Z',
        withdrawn: false,
      },
    ]);
  });

  it('validates Mixed Team award reviews carrying non-UUID team identifiers against the IPC schema', async () => {
    const { service, repository } = setup();
    await appointCertifiers(service);
    const base = (await service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books[0]!;
    const content = JSON.parse(repository.findBookById(base.id)!.contentJson);
    content.finalResults[0].results[0] = {
      ...content.finalResults[0].results[0],
      subjectKind: 'MIXED_TEAM',
      participantId: 'JPN-1',
      name: 'Japan 1',
    };
    const originalId = crypto.randomUUID();
    const revisedId = crypto.randomUUID();
    repository.reserveBook(originalId, CHAMPIONSHIP_ID, 'Registrar', new Date('2026-09-02T06:00:00.000Z'));
    repository.appendBook({
      id: originalId,
      sourceHash: base.sourceHash,
      contentJson: JSON.stringify(content),
      findings: [],
      requiredSigners: base.requiredSigners,
    });
    for (const signer of base.requiredSigners)
      await service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: originalId,
        appointmentId: signer.appointmentId,
        statement: 'Reviewed',
      });
    await certify(service, {
      championshipId: CHAMPIONSHIP_ID,
      bookId: originalId,
      officialName: 'Chair',
      statement: 'Ok',
    });
    const presentationId = crypto.randomUUID();
    await service.recordAward(
      {
        championshipId: CHAMPIONSHIP_ID,
        bookId: originalId,
        id: presentationId,
        occurredAt: '2026-09-02T06:15:00.000Z',
        reference: 'Mixed team awards register 1',
        action: { kind: 'PRESENTED', recipient: 'Japan 1', award: 'Gold medal', sourceResultId: RESULT_ID },
      },
      { id: crypto.randomUUID(), name: 'Awards clerk' },
    );
    repository.reserveBook(revisedId, CHAMPIONSHIP_ID, 'Registrar', new Date('2026-09-02T06:30:00.000Z'));
    repository.appendBook({
      id: revisedId,
      sourceHash: 'b'.repeat(64),
      contentJson: JSON.stringify(content),
      findings: [],
      requiredSigners: [],
    });

    const reviewed = service.reviewAward({
      championshipId: CHAMPIONSHIP_ID,
      bookId: originalId,
      revisedBookId: revisedId,
      presentationId,
    });

    expect(awardReview.parse(reviewed)).toEqual(reviewed);
    expect(reviewed.original?.subjectKind).toBe('MIXED_TEAM');
    expect(reviewed.original?.participantId).toBe('JPN-1');
  });
});
