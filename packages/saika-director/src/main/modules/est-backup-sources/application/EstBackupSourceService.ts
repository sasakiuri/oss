import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { sha256Json } from '@/main/domain/sha256Json';
import {
  EstBackupSourceSchema,
  type EstBackupSourceDto,
  type EstBackupSourceSummaryDto,
  type EstBackupRecordImportReceiptDto,
} from '@/shared/ipc/contracts';

import { readArchivedSeriesJournal, reviewArchivedSeries } from '../domain/ArchivedSeriesJournal';

export interface IEstBackupSourceRepository {
  append(source: EstBackupSourceDto): void;
  find(id: string): EstBackupSourceDto | null;
  list(eventId: string): EstBackupSourceSummaryDto[];
}
export interface IEstBackupSourceReader {
  get(id: string): EstBackupSourceDto;
}
export interface IEstBackupSourceRetention {
  retain(
    eventId: string,
    content: string,
    receipt: Extract<EstBackupRecordImportReceiptDto, { status: 'IMPORTED' }>,
    journalReferenceId?: string,
  ): EstBackupSourceDto;
}

/** Stores acquired evidence without access to competition scores, rankings or result approvals. */
export class EstBackupSourceService implements IEstBackupSourceReader, IEstBackupSourceRetention {
  constructor(
    private readonly repository: IEstBackupSourceRepository,
    private readonly eventExists: (id: string) => boolean,
    private readonly now: () => Date = () => new Date(),
  ) {}
  retain(
    eventId: string,
    content: string,
    receipt: Extract<EstBackupRecordImportReceiptDto, { status: 'IMPORTED' }>,
    journalReferenceId?: string,
  ) {
    if (!this.eventExists(eventId)) throw new Error('Select an existing event before retaining a backup source');
    const baseline = journalReferenceId && receipt.journal ? this.repository.find(journalReferenceId) : null;
    if (baseline && (baseline.id !== journalReferenceId || baseline.eventId !== eventId || !baseline.journal))
      throw new Error('Archived comparison reference does not belong to this capture');
    if (baseline) assertIntegrity(EstBackupSourceSchema.parse(baseline));
    const journalReview = baseline ? reviewArchivedSeries(baseline.id, baseline.content, content) : undefined;
    // The first original and its comparison reference are committed in the same insert.
    const id = !baseline && receipt.journal && journalReferenceId ? journalReferenceId : randomUUID();
    const source = EstBackupSourceSchema.parse({
      ...receipt,
      journalReview,
      id,
      eventId,
      content,
      sourceReference: `EST_SOURCE:${id}; ${receipt.sourceReference}${journalReview?.state === 'UNCONFIRMED' ? '; participant or source settings require review' : ''}`,
      recordsSha256: backupRecordsDigest(receipt.records),
      recordCount: receipt.records.length,
      importedAt: this.now().toISOString(),
    });
    assertIntegrity(source);
    this.repository.append(source);
    return source;
  }
  get(id: string): EstBackupSourceDto {
    const found = this.repository.find(id);
    if (!found) throw new Error('The retained EST backup source was not found');
    const source = EstBackupSourceSchema.parse(found);
    if (source.id !== id) throw new Error('The backup source identity does not match');
    assertIntegrity(source);
    if (source.journalReview) {
      const reference = EstBackupSourceSchema.parse(this.repository.find(source.journalReview.referenceSourceId));
      if (
        reference.id !== source.journalReview.referenceSourceId ||
        reference.eventId !== source.eventId ||
        !reference.journal ||
        reference.journalReview
      )
        throw new Error('Invalid archived comparison reference');
      assertIntegrity(reference);
      if (
        !isDeepStrictEqual(source.journalReview, reviewArchivedSeries(reference.id, reference.content, source.content))
      )
        throw new Error('Retained journal comparison integrity check failed');
    }
    return source;
  }
  list(eventId: string): EstBackupSourceSummaryDto[] {
    return this.repository.list(eventId);
  }
}

export function backupRecordsDigest(records: EstBackupSourceDto['records']): string {
  return sha256Json(
    records.map((record) => ({
      key: record.key,
      rank: record.rank ?? null,
      totalScore: record.totalScore,
      ...(record.shotScores !== undefined ? { shotScores: record.shotScores } : {}),
      ...(record.seriesScores !== undefined ? { seriesScores: record.seriesScores } : {}),
    })),
  );
}
function assertIntegrity(source: EstBackupSourceDto) {
  if (
    Buffer.byteLength(source.content, 'utf8') !== source.sizeBytes ||
    createHash('sha256').update(source.content, 'utf8').digest('hex') !== source.sha256 ||
    backupRecordsDigest(source.records) !== source.recordsSha256 ||
    (source.journal && !isDeepStrictEqual(source.journal, readArchivedSeriesJournal(source.content))) ||
    source.records.length !== source.recordCount
  )
    throw new Error('Retained backup source integrity check failed');
}
