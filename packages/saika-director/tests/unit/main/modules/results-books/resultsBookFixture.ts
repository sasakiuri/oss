// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type { InferHandlers } from '@sasakiuri/saika-ipc';
import { vi } from 'vitest';

import { SqliteParticipantRosterRequests } from '@/main/modules/adjudication-cases/infra/SqliteParticipantRosterRequests';
import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import type { IOfficialSigningPolicy } from '@/main/modules/official-signing';
import type { OperatorAccessService } from '@/main/modules/operator-access';
import {
  ChampionshipOfficials,
  type IResultsBookRecordCandidateSource,
  type IResultsBookResultSnapshotSource,
  RecordClaimService,
  ResultsBookDistributionRegister,
  ResultsBookEditionService,
  ResultsBookSource,
  ResultsBookWorkspace,
} from '@/main/modules/results-books';
import { resultsBooksModule } from '@/main/modules/results-books/resultsBooks.module';
import type {
  ResultsBookDocumentFormat,
  ResultsBookExportResult,
} from '@/main/modules/results-books/application/IResultsBookDocumentExporter';
import {
  resultsBookJson,
  type ResultsBookDocument,
} from '@/main/modules/results-books/domain/publicResultsBookContent';
import type { FileCommitGuard } from '@/main/shared-infra/files/writeFileAtomic';
import { SqliteBookAwardReviewRecords } from '@/main/modules/results-books/infra/SqliteBookAwardReviewRecords';
import { SqliteChampionshipOfficialLedger } from '@/main/modules/results-books/infra/SqliteChampionshipOfficialLedger';
import { SqliteRecordClaimRepository } from '@/main/modules/results-books/infra/SqliteRecordClaimRepository';
import { SqliteResultsBookDistributionRepository } from '@/main/modules/results-books/infra/SqliteResultsBookDistributionRepository';
import { SqliteResultsBookEditionRepository } from '@/main/modules/results-books/infra/SqliteResultsBookEditionRepository';
import { createResultStorage } from '@/main/composition/createResultStorage';
import { SqliteAppliedScoreCorrections } from '@/main/modules/score-corrections/infra/SqliteAppliedScoreCorrections';
import { SqliteStartListScheduleReader } from '@/main/modules/start-lists/infra/SqliteStartListScheduleReader';
import type { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import type { resultsBooksContract } from '@/shared/ipc/contracts';
import { migratedDatabase } from '../../../../helpers/database';
import { manualSigning } from '../../../../helpers/officialSigning';

export const CHAMPIONSHIP_ID = '11111111-1111-4111-8111-111111111111';
export const EVENT_ID = '22222222-2222-4222-8222-222222222222';
export const PARTICIPANT_ID = '33333333-3333-4333-8333-333333333333';
export const RESULT_ID = '44444444-4444-4444-8444-444444444444';
export const SNAPSHOT_REVISION = 'a'.repeat(64);

type ResultsBookHandlers = InferHandlers<typeof resultsBooksContract>;
type ModuleServices = Omit<Parameters<typeof resultsBooksModule.register>[0], 'ipcRouter' | 'operatorAccessService'>;
type Recorder = { id: string; name: string } | null;

/**
 * A championship with one published Qualification result and its Results Book services, called through the IPC
 * module: each command answers with the workspace the module composes after it.
 */
export function resultsBookFixture(
  entryStatus = 'COMPETING',
  additionalRecordCandidates: readonly IResultsBookRecordCandidateSource[] = [],
  signing?: IOfficialSigningPolicy,
  migrationVersion?: number,
) {
  const database = migratedDatabase(migrationVersion);
  database.pragma('foreign_keys = ON');
  database
    .prepare('INSERT INTO championships (id, name, date, venue) VALUES (?, ?, ?, ?)')
    .run(CHAMPIONSHIP_ID, 'ISSF Championship', '2026-09-02', 'Range A');
  database
    .prepare(
      `INSERT INTO events (id, championship_id, name, event_type, round, sort_order)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(EVENT_ID, CHAMPIONSHIP_ID, '10m Air Rifle Women', 'AR60W', 'Qualification', 1);
  database
    .prepare(
      `INSERT INTO participants (
        id, event_id, player_name, affiliation, sort_order, family_name, start_number,
        issf_id, nation_code, gender, entry_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(PARTICIPANT_ID, EVENT_ID, 'Aiko Sato', 'Japan', 1, 'Sato', '101', 'ISSF-101', 'JPN', 'F', entryStatus);
  database
    .prepare(
      `INSERT INTO results (
        id, event_id, participant_id, player_name, affiliation, relay_number, total_score,
        shots_detail, family_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(RESULT_ID, EVENT_ID, PARTICIPANT_ID, 'Aiko Sato', 'Japan', 1, 632.4, '[]', 'Sato');
  database
    .prepare(
      `INSERT INTO result_publication_entries (
        id, event_id, result_scope, entry_type, preliminary_id, payload_json, recorded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      '55555555-5555-4555-8555-555555555555',
      EVENT_ID,
      'QUALIFICATION',
      'OFFICIAL_PUBLISHED',
      '66666666-6666-4666-8666-666666666666',
      JSON.stringify({ snapshotRevision: SNAPSHOT_REVISION }),
      '2026-09-02T06:00:00.000Z',
    );

  const repository = new SqliteResultsBookEditionRepository(database);
  const snapshotState = { revision: SNAPSHOT_REVISION, publicationIssues: [] as string[] };
  const snapshots: IResultsBookResultSnapshotSource = {
    load: vi.fn((eventId, resultScope) => {
      if (eventId !== EVENT_ID || resultScope !== 'QUALIFICATION') {
        throw new Error('Unexpected result snapshot request');
      }
      const result = database.prepare('SELECT total_score FROM results WHERE id = ?').get(RESULT_ID) as {
        total_score: number;
      };
      return {
        eventId,
        resultScope,
        snapshotRevision: snapshotState.revision,
        officialPublicationRevision: SNAPSHOT_REVISION,
        // Stands in for result-publication: the Official revision is current while unchanged and unheld.
        qualification: [],
        officialCurrent: snapshotState.revision === SNAPSHOT_REVISION && snapshotState.publicationIssues.length === 0,
        publicationIssues: [...snapshotState.publicationIssues],
        results: [
          {
            resultId: RESULT_ID,
            participantId: PARTICIPANT_ID,
            subjectKind: 'INDIVIDUAL' as const,
            rank: 1,
            playerName: 'Aiko Sato',
            affiliation: 'Japan',
            totalScore: result.total_score,
            classificationCode: null,
            status: 'confirmed' as const,
          },
        ],
      };
    }),
  };
  // The last JSON file the exporter saved.
  const written = { path: '', content: '' };
  const documentExporter = {
    renderPdf: vi.fn(async (document: Readonly<Record<string, unknown>>) => ({
      bytes: Buffer.from(JSON.stringify(document)),
      rendererDigest: 'b'.repeat(64),
    })),
    savePdf: vi.fn(async (bytes: Buffer, fileName: string): Promise<ResultsBookExportResult> => ({
      status: 'COMPLETED',
      path: fileName,
      fileName,
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })),
    export: vi.fn(
      async (
        document: ResultsBookDocument,
        format: ResultsBookDocumentFormat,
        fileName: string,
        _commit?: FileCommitGuard,
      ): Promise<ResultsBookExportResult> => {
        if (format !== 'JSON') {
          return { status: 'COMPLETED', path: `/tmp/${fileName}`, fileName, sizeBytes: 100, sha256: 'a'.repeat(64) };
        }
        written.path = '/tmp/official-results-book.json';
        written.content = resultsBookJson(document);
        return {
          status: 'COMPLETED',
          path: written.path,
          fileName: 'official-results-book.json',
          sizeBytes: Buffer.byteLength(written.content),
          sha256: createHash('sha256').update(written.content).digest('hex'),
        };
      },
    ),
  };
  const source = new ResultsBookSource(
    new SqliteChampionshipRecordReader(database),
    new SqliteStartListScheduleReader(database),
    createResultStorage(database).eventResultRows,
    snapshots,
    additionalRecordCandidates,
  );
  const now = vi.fn(() => new Date('2026-09-02T07:00:00.000Z'));
  const signingPolicy = signing ?? manualSigning();
  const championshipOfficials = new ChampionshipOfficials(
    new SqliteChampionshipOfficialLedger(database),
    signingPolicy,
    now,
  );
  const recordClaimService = new RecordClaimService(
    new SqliteRecordClaimRepository(database),
    championshipOfficials,
    source,
    now,
  );
  const resultsBookEditionService = new ResultsBookEditionService(
    repository,
    championshipOfficials,
    recordClaimService,
    source,
    documentExporter,
    signingPolicy,
    () => undefined,
    now,
  );
  const resultsBookDistributionRegister = new ResultsBookDistributionRegister(
    new SqliteResultsBookDistributionRepository(database),
    new SqliteBookAwardReviewRecords(
      database,
      new SqliteAppliedScoreCorrections(database),
      new SqliteParticipantRosterRequests(database),
    ),
    repository,
    signingPolicy,
    () => undefined,
    now,
  );
  const service = resultsBookCommands({
    championshipOfficials,
    recordClaimService,
    resultsBookEditionService,
    resultsBookDistributionRegister,
    resultsBookWorkspace: new ResultsBookWorkspace(championshipOfficials, recordClaimService, repository, source),
  });
  return { database, service, repository, written, snapshotState, documentExporter, now };
}

/**
 * The Results Book procedures as the operator calls them, through the handlers the IPC module registers. The award
 * review and publication status are read directly: their handlers only wrap the same read.
 */
function resultsBookCommands(services: ModuleServices) {
  let handlers: ResultsBookHandlers | undefined;
  let actor: Recorder = null;
  resultsBooksModule.register({
    ...services,
    ipcRouter: {
      register: (_contract: unknown, registered: ResultsBookHandlers) => {
        handlers = registered;
      },
    } as unknown as IpcRouter,
    operatorAccessService: { currentActor: () => actor } as unknown as OperatorAccessService,
  });
  if (!handlers) throw new Error('Results Book handlers were not registered');
  const procedures = handlers;
  const as =
    <I, O>(command: (input: I) => O) =>
    (input: I, recorder: Recorder) => {
      actor = recorder;
      return command(input);
    };
  return {
    getWorkspace: (championshipId: string) => procedures.getWorkspace({ championshipId }),
    appointOfficial: procedures.appointOfficial,
    revokeOfficial: procedures.revokeOfficial,
    createRecordClaim: procedures.createRecordClaim,
    appendRecordClaimEntry: procedures.appendRecordClaimEntry,
    generateBook: (championshipId: string, createdBy: string) => procedures.generateBook({ championshipId, createdBy }),
    signBook: procedures.signBook,
    prepareBookPdf: procedures.prepareBookPdf,
    finalizeBook: procedures.finalizeBook,
    exportBook: (bookId: string, format?: 'JSON' | 'HTML' | 'PDF', purpose?: 'DISTRIBUTION' | 'ARCHIVE') =>
      purpose === 'ARCHIVE'
        ? procedures.exportArchivedBook({ bookId, format: format ?? 'JSON' })
        : procedures.exportBook({ bookId, format }),
    withdrawBook: procedures.withdrawBook,
    recordAward: as(procedures.recordAward),
    recordTransferEvent: as(procedures.recordTransferEvent),
    recordCorrectionNotice: as(procedures.recordCorrectionNotice),
    reviewAward: (input: Parameters<ResultsBookDistributionRegister['reviewAward']>[0]) =>
      services.resultsBookDistributionRegister.reviewAward(input),
    getPublicationStatus: (bookId: string) => services.resultsBookDistributionRegister.getPublicationStatus(bookId),
  };
}

export type ResultsBookCommands = ReturnType<typeof resultsBookCommands>;

export async function certify(
  service: ResultsBookCommands,
  input: Parameters<ResultsBookCommands['prepareBookPdf']>[0],
) {
  const { books } = await service.prepareBookPdf(input);
  return service.finalizeBook({
    ...input,
    pdfSha256: books.find((book) => book.id === input.bookId)!.pdfProof!.sha256,
  });
}

export async function appointCertifiers(service: ResultsBookCommands) {
  let workspace = await service.appointOfficial({
    championshipId: CHAMPIONSHIP_ID,
    role: 'TECHNICAL_DELEGATE',
    officialName: 'TD A',
    statement: 'Official appointment list',
    recordedBy: 'Organizing Committee',
  });
  workspace = await service.appointOfficial({
    championshipId: CHAMPIONSHIP_ID,
    role: 'RTS_JURY_CHAIR',
    officialName: 'RTS Chair A',
    statement: 'Official appointment list',
    recordedBy: 'Organizing Committee',
  });
  return workspace;
}
