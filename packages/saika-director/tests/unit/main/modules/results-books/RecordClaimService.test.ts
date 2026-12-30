import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IResultsBookRecordCandidateSource } from '@/main/modules/results-books';

import {
  appointCertifiers,
  certify,
  CHAMPIONSHIP_ID,
  EVENT_ID,
  PARTICIPANT_ID,
  RESULT_ID,
  resultsBookFixture,
} from './resultsBookFixture';

describe('RecordClaimService', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function setup(...args: Parameters<typeof resultsBookFixture>) {
    const fixture = resultsBookFixture(...args);
    database = fixture.database;
    return fixture;
  }

  it('keeps open record claims out of the official book and certifies a verified claim', async () => {
    const { service, repository, written, documentExporter } = setup();
    let workspace = await appointCertifiers(service);
    const technicalDelegate = workspace.officials.find((official) => official.role === 'TECHNICAL_DELEGATE')!;

    workspace = await service.createRecordClaim({
      championshipId: CHAMPIONSHIP_ID,
      resultId: RESULT_ID,
      resultScope: 'QUALIFICATION',
      code: 'QWR',
      resultBasis: 'QUALIFICATION_OR_ELIMINATION',
      benchmarkScoreX10: 6323,
      olympicGamesConfirmed: false,
      claimedBy: 'RTS Officer A',
      achievedAt: '2026-09-02T05:30:00.000Z',
    });
    const claim = workspace.recordClaims[0]!;

    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    expect(workspace.books[0]?.findings).toContain('Record claim QWR for Aiko Sato is unresolved (DRAFT)');
    expect(JSON.parse(repository.findBookById(workspace.books[0]!.id)!.contentJson).newAndEqualledRecords).toEqual([]);

    workspace = await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'TD_CONFIRMED',
      statement: 'Final result and application checked',
      officialName: technicalDelegate.officialName,
      appointmentId: technicalDelegate.appointmentId,
    });
    workspace = await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'SUBMITTED',
      statement: 'Application submitted to ISSF',
      officialName: 'Secretary General A',
      reference: 'SUB-2026-001',
    });
    workspace = await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'TECHNICAL_COMMITTEE_VERIFIED',
      statement: 'Application verified',
      officialName: 'Technical Committee A',
      reference: 'TC-2026-001',
    });
    expect(workspace.recordClaims[0]).toMatchObject({ status: 'VERIFIED', sourceCurrent: true });

    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    const book = workspace.books[1]!;
    await expect(service.exportBook(book.id, 'HTML')).rejects.toThrow('certified');
    await expect(service.exportBook(book.id, 'PDF')).rejects.toThrow('certified');
    expect(documentExporter.export).not.toHaveBeenCalled();
    expect(book.findings).toEqual([]);
    const content = JSON.parse(repository.findBookById(book.id)!.contentJson);
    expect(content.newAndEqualledRecords).toMatchObject([
      {
        code: 'QWR',
        resultBasis: 'QUALIFICATION_OR_ELIMINATION',
        subjectName: 'Aiko Sato',
      },
    ]);
    expect(content.finalResults[0].results[0]).toMatchObject({
      name: 'Aiko Sato',
      familyName: 'SATO',
      bibNumber: '101',
      nationCode: 'JPN',
    });

    for (const signer of book.requiredSigners) {
      workspace = await service.signBook({
        championshipId: CHAMPIONSHIP_ID,
        bookId: book.id,
        appointmentId: signer.appointmentId,
        statement: 'I certify this Results Book version',
      });
    }
    workspace = await certify(service, {
      championshipId: CHAMPIONSHIP_ID,
      bookId: book.id,
      officialName: 'Results Officer A',
      statement: 'Required contents and signatures verified',
    });
    expect(workspace.books).toMatchObject([
      { versionNumber: 1, status: 'DRAFT', signatures: [], finalizedAt: null },
      {
        versionNumber: 2,
        status: 'CERTIFIED',
        signatures: book.requiredSigners.map(({ appointmentId }) => ({ appointmentId })),
        finalizedAt: '2026-09-02T07:00:00.000Z',
      },
    ]);

    const exported = await service.exportBook(book.id);
    expect(exported).toMatchObject({ status: 'COMPLETED', fileName: 'official-results-book.json' });
    expect(written.path).toBe('/tmp/official-results-book.json');
    const certification = JSON.parse(written.content).resultsCertification;
    expect(certification.requiredRoles).toEqual(['TECHNICAL_DELEGATE', 'JURY_CHAIR']);
    expect(certification.requiredSigners).toHaveLength(2);
    expect(certification.signatures).toHaveLength(2);
    await service.exportBook(book.id, 'HTML');
    await service.exportBook(book.id, 'PDF');
    expect(documentExporter.export).toHaveBeenNthCalledWith(
      1,
      JSON.parse(written.content),
      'JSON',
      `official-results-book-v${book.versionNumber}.json`,
      expect.any(Function),
    );
    expect(documentExporter.export).toHaveBeenNthCalledWith(
      2,
      JSON.parse(written.content),
      'HTML',
      `official-results-book-v${book.versionNumber}.html`,
      expect.any(Function),
    );
    expect(documentExporter.savePdf).toHaveBeenLastCalledWith(
      repository.findPdfProof(book.id)!.bytes,
      `official-results-book-v${book.versionNumber}.pdf`,
      expect.any(Function),
    );

    database!.prepare('UPDATE participants SET entry_status = ? WHERE id = ?').run('OOC', PARTICIPANT_ID);
    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    expect(workspace.books[2]?.findings).toContain(
      'Record claim QWR for Aiko Sato is not based on the current Official result',
    );
    const staleBook = workspace.books[2]!;
    expect(JSON.parse(repository.findBookById(staleBook.id)!.contentJson).newAndEqualledRecords).toEqual([]);
    expect(workspace.recordClaims[0]).toMatchObject({ status: 'VERIFIED', sourceCurrent: false });
    expect(JSON.parse(repository.findBookById(book.id)!.contentJson).newAndEqualledRecords).toHaveLength(1);
  });

  it.each(['RPO', 'MQS', 'OOC'])('rejects an %s entry as a record source', async (entryStatus) => {
    const { service } = setup(entryStatus);
    await expect(
      service.createRecordClaim({
        championshipId: CHAMPIONSHIP_ID,
        resultId: RESULT_ID,
        resultScope: 'QUALIFICATION',
        code: 'QWR',
        resultBasis: 'QUALIFICATION_OR_ELIMINATION',
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: false,
        claimedBy: 'RTS Officer A',
        achievedAt: '2026-09-02T05:30:00.000Z',
      }),
    ).rejects.toThrow('cannot establish ISSF records');
  });

  it('accepts a Team candidate from an independent source and detects when that aggregate changes', async () => {
    let scoreDeltaX10 = 0;
    const teamResultId = '77777777-7777-5777-8777-777777777777';
    const candidateSource: IResultsBookRecordCandidateSource = {
      eligibleRecordResults: vi.fn(() => [
        {
          eventId: EVENT_ID,
          eventName: '10m Air Rifle Women',
          resultScope: 'QUALIFICATION' as const,
          resultId: teamResultId,
          subjectKind: 'TEAM' as const,
          subjectId: 'JPN-WOMEN-A',
          subjectName: 'Japan',
          nationCode: 'JPN',
          entryStatus: 'COMPETING',
          scoreX10: 18886 + scoreDeltaX10,
          snapshotRevision: (scoreDeltaX10 === 0 ? 'b' : 'c').repeat(64),
          members: [
            recordMember('33333333-3333-4333-8333-333333333331', 'Aiko Sato', 6324),
            recordMember('33333333-3333-4333-8333-333333333332', 'Mei Ito', 6291),
            recordMember('33333333-3333-4333-8333-333333333334', 'Yui Abe', 6271 + scoreDeltaX10),
          ],
        },
      ]),
    };
    const { service, repository } = setup('COMPETING', [candidateSource]);

    let workspace = await appointCertifiers(service);
    const technicalDelegate = workspace.officials.find((official) => official.role === 'TECHNICAL_DELEGATE')!;
    expect(workspace.eligibleRecordResults).toContainEqual(
      expect.objectContaining({ resultId: teamResultId, subjectKind: 'TEAM', subjectName: 'Japan' }),
    );
    workspace = await service.createRecordClaim({
      championshipId: CHAMPIONSHIP_ID,
      resultId: teamResultId,
      resultScope: 'QUALIFICATION',
      code: 'QWR',
      resultBasis: 'QUALIFICATION_OR_ELIMINATION',
      benchmarkScoreX10: 18885,
      olympicGamesConfirmed: false,
      claimedBy: 'RTS Officer A',
      achievedAt: '2026-09-02T05:30:00.000Z',
    });
    expect(workspace.recordClaims[0]?.source).toMatchObject({ subjectKind: 'TEAM', scoreX10: 18886 });
    const claim = workspace.recordClaims[0]!;
    workspace = await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'TD_CONFIRMED',
      statement: 'Team composition and Official member results checked',
      officialName: technicalDelegate.officialName,
      appointmentId: technicalDelegate.appointmentId,
    });
    workspace = await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'SUBMITTED',
      statement: 'Team record report submitted',
      officialName: 'Secretary General A',
    });
    workspace = await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'TECHNICAL_COMMITTEE_VERIFIED',
      statement: 'Team record report verified',
      officialName: 'Technical Committee A',
      reference: 'TC-TEAM-2026-001',
    });
    expect(workspace.recordClaims[0]?.status).toBe('VERIFIED');

    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    expect(workspace.books[0]?.findings).toEqual([]);
    expect(
      JSON.parse(repository.findBookById(workspace.books[0]!.id)!.contentJson).newAndEqualledRecords,
    ).toMatchObject([
      {
        subjectKind: 'TEAM',
        subjectName: 'Japan',
        scoreX10: 18886,
        members: [
          { playerName: 'Aiko Sato', scoreX10: 6324 },
          { playerName: 'Mei Ito', scoreX10: 6291 },
          { playerName: 'Yui Abe', scoreX10: 6271 },
        ],
      },
    ]);

    scoreDeltaX10 = 1;
    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    expect(workspace.books[1]?.findings).toContain(
      'Record claim QWR for Japan is not based on the current Official result',
    );
  });

  it('rejects a Team claim when its replaceable source omits member evidence', async () => {
    const candidateSource: IResultsBookRecordCandidateSource = {
      eligibleRecordResults: vi.fn(() => [
        {
          eventId: EVENT_ID,
          eventName: '10m Air Rifle Women',
          resultScope: 'QUALIFICATION' as const,
          resultId: '77777777-7777-5777-8777-777777777777',
          subjectKind: 'TEAM' as const,
          subjectId: 'JPN-WOMEN-A',
          subjectName: 'Japan',
          nationCode: 'JPN',
          entryStatus: 'COMPETING',
          scoreX10: 18886,
          snapshotRevision: 'b'.repeat(64),
        },
      ]),
    };
    const { service } = setup('COMPETING', [candidateSource]);

    await expect(
      service.createRecordClaim({
        championshipId: CHAMPIONSHIP_ID,
        resultId: '77777777-7777-5777-8777-777777777777',
        resultScope: 'QUALIFICATION',
        code: 'QWR',
        resultBasis: 'QUALIFICATION_OR_ELIMINATION',
        benchmarkScoreX10: 18885,
        olympicGamesConfirmed: false,
        claimedBy: 'RTS Officer A',
        achievedAt: '2026-09-02T05:30:00.000Z',
      }),
    ).rejects.toThrow('must preserve all three member results');
  });

  it.each(['07:00', '06:59'])('replaces a verified no-Final claim after its void at %s', async (time) => {
    const { service, now, repository } = setup();
    let workspace = await appointCertifiers(service);
    const technicalDelegate = workspace.officials.find((official) => official.role === 'TECHNICAL_DELEGATE')!;
    const create = () =>
      service.createRecordClaim({
        championshipId: CHAMPIONSHIP_ID,
        resultId: RESULT_ID,
        resultScope: 'QUALIFICATION',
        code: 'WRJ',
        resultBasis: 'RECOGNIZED_NO_FINAL_TOTAL',
        benchmarkScoreX10: 6323,
        olympicGamesConfirmed: false,
        claimedBy: 'RTS Officer A',
        achievedAt: '2026-09-02T05:30:00.000Z',
      });

    workspace = await create();
    const claim = workspace.recordClaims[0]!;
    expect(claim.resultBasis).toBe('RECOGNIZED_NO_FINAL_TOTAL');
    await expect(create()).rejects.toThrow('non-void claim already exists');

    await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'TD_CONFIRMED',
      statement: 'Eligibility and total result checked',
      officialName: technicalDelegate.officialName,
      appointmentId: technicalDelegate.appointmentId,
    });
    await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'SUBMITTED',
      statement: 'Submitted',
      officialName: 'Secretary General A',
    });
    await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'TECHNICAL_COMMITTEE_VERIFIED',
      statement: 'Verified',
      officialName: 'Technical Committee A',
      reference: 'TC-2026-002',
    });
    await expect(
      service.appendRecordClaimEntry({
        championshipId: CHAMPIONSHIP_ID,
        claimId: claim.id,
        type: 'VOID',
        statement: 'Official correction required',
        officialName: 'Technical Committee A',
      }),
    ).rejects.toThrow('formal correction or withdrawal reference');

    now.mockReturnValue(new Date(`2026-09-02T${time}:00.000Z`));
    workspace = await service.appendRecordClaimEntry({
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'VOID',
      statement: 'Official correction required',
      officialName: 'Technical Committee A',
      reference: 'TC-CORRECTION-2026-001',
    });
    const reloaded = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    expect(JSON.parse(repository.findBookById(reloaded.books[0]!.id)!.contentJson).newAndEqualledRecords).toEqual([]);
    expect(workspace.recordClaims[0]?.status).toBe('VOID');
    expect(reloaded.recordClaims[0]?.entries.map((entry) => entry.type)).toEqual([
      'TD_CONFIRMED',
      'SUBMITTED',
      'TECHNICAL_COMMITTEE_VERIFIED',
      'VOID',
    ]);

    workspace = await create();
    expect(workspace.recordClaims).toHaveLength(2);
    expect(workspace.recordClaims[1]).toMatchObject({ status: 'DRAFT', resultBasis: 'RECOGNIZED_NO_FINAL_TOTAL' });
  });

  it('excludes results and blocks certification when the Official publication is stale', async () => {
    const { service, snapshotState } = setup();
    snapshotState.revision = 'b'.repeat(64);

    let workspace = await service.getWorkspace(CHAMPIONSHIP_ID);
    expect(workspace.eligibleRecordResults).toEqual([]);

    workspace = await appointCertifiers(service);
    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    expect(workspace.books[0]?.findings).toContain(
      'Event 10m Air Rifle Women Official publication does not match the current result revision',
    );
  });

  it('excludes results and blocks the Results Book when an Official result is under review', async () => {
    const { service, snapshotState } = setup();
    snapshotState.publicationIssues = ['Irregular shot case is unresolved'];

    let workspace = await service.getWorkspace(CHAMPIONSHIP_ID);
    expect(workspace.eligibleRecordResults).toEqual([]);

    workspace = await appointCertifiers(service);
    workspace = await service.generateBook(CHAMPIONSHIP_ID, 'Results Officer A');
    expect(workspace.books[0]?.findings).toContain(
      'Event 10m Air Rifle Women result projection is unavailable: Official result has current publication blockers: Irregular shot case is unresolved',
    );
  });

  it('refuses record claims and entries outside the published results, the appointment and the reference', async () => {
    const { service } = setup();
    const { officials } = await appointCertifiers(service);
    const delegate = officials.find((official) => official.role === 'TECHNICAL_DELEGATE')!;
    const chair = officials.find((official) => official.role === 'RTS_JURY_CHAIR')!;
    const claimInput = {
      championshipId: CHAMPIONSHIP_ID,
      resultId: RESULT_ID,
      resultScope: 'QUALIFICATION' as const,
      code: 'QWR' as const,
      resultBasis: 'QUALIFICATION_OR_ELIMINATION' as const,
      benchmarkScoreX10: 6323,
      olympicGamesConfirmed: false,
      claimedBy: 'RTS Officer A',
      achievedAt: '2026-09-02T05:30:00.000Z',
    };
    await expect(service.createRecordClaim({ ...claimInput, resultId: crypto.randomUUID() })).rejects.toThrow(
      'The selected result is not an officially published result for this championship',
    );
    await expect(service.createRecordClaim({ ...claimInput, achievedAt: 'not a date' })).rejects.toThrow(
      'achievedAt must be valid',
    );
    const claim = (await service.createRecordClaim(claimInput)).recordClaims[0]!;
    expect(claim).toMatchObject({
      ruleReference: 'ISSF 3.10.2.3, 6.14.9.3, 6.14.9.4, Annex R',
      createdAt: '2026-09-02T07:00:00.000Z',
      status: 'DRAFT',
      sourceCurrent: true,
    });
    const entry = {
      championshipId: CHAMPIONSHIP_ID,
      claimId: claim.id,
      type: 'TD_CONFIRMED' as const,
      statement: 'Checked',
      officialName: delegate.officialName,
      appointmentId: delegate.appointmentId,
    };
    await expect(service.appendRecordClaimEntry({ ...entry, claimId: crypto.randomUUID() })).rejects.toThrow(
      'Record claim not found',
    );
    await expect(service.appendRecordClaimEntry({ ...entry, championshipId: crypto.randomUUID() })).rejects.toThrow(
      'Record claim not found',
    );
    await expect(service.appendRecordClaimEntry({ ...entry, type: 'SUBMITTED' })).rejects.toThrow(
      'TD confirmation is required before submission',
    );
    await expect(service.appendRecordClaimEntry({ ...entry, appointmentId: chair.appointmentId })).rejects.toThrow(
      'An active Technical Delegate appointment must confirm the record report',
    );
    await expect(service.appendRecordClaimEntry({ ...entry, officialName: 'TD B' })).rejects.toThrow(
      'The confirming name must match the selected Technical Delegate appointment',
    );
    await service.appendRecordClaimEntry({ ...entry, officialName: ` ${delegate.officialName} ` });
    const submission = { ...entry, type: 'SUBMITTED' as const, officialName: 'Secretary', appointmentId: undefined };
    await service.appendRecordClaimEntry(submission);
    await expect(
      service.appendRecordClaimEntry({ ...submission, type: 'TECHNICAL_COMMITTEE_VERIFIED', reference: ' ' }),
    ).rejects.toThrow('ISSF Technical Committee verification requires a reference');
    expect(
      (await service.appendRecordClaimEntry({ ...submission, type: 'REJECTED', reference: ' TC-1 ' })).recordClaims[0],
    ).toMatchObject({
      status: 'REJECTED',
      entries: [
        { type: 'TD_CONFIRMED', officialName: 'TD A', appointmentId: delegate.appointmentId, reference: null },
        { type: 'SUBMITTED', officialName: 'Secretary', appointmentId: null, reference: null },
        { type: 'REJECTED', reference: 'TC-1', recordedAt: '2026-09-02T07:00:00.000Z' },
      ],
    });
  });
});

function recordMember(participantId: string, playerName: string, scoreX10: number) {
  return {
    participantId,
    playerName,
    familyName: playerName.split(' ').at(-1) ?? playerName,
    nationCode: 'JPN',
    gender: 'F',
    entryStatus: 'COMPETING',
    scoreX10,
    classificationCode: null,
    decisionCount: 0,
  };
}
