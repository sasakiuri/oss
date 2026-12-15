import { readArchivedSeriesJournal, type IEstBackupSourceRetention } from '@/main/modules/est-backup-sources';
import type { EstBackupRecordImportReceiptDto } from '@/shared/ipc/contracts';

import { EstBackupRecordParserRegistry, type EstBackupRecordParser } from '../domain/EstBackupRecordParser';

import type { IEstBackupRecordFileGateway, SelectedEstBackupRecordFile } from './EstBackupRecordFileGateway';

export class EstBackupRecordImportService {
  constructor(
    private readonly files: IEstBackupRecordFileGateway,
    private readonly parsers: EstBackupRecordParserRegistry,
    private readonly sources: IEstBackupSourceRetention,
  ) {}

  get supportedExtensions(): readonly string[] {
    return [...new Set([...this.parsers.supportedExtensions, '.xml'])];
  }

  /** Lets the operator choose a backup file and retains it for the event; without a parser the extension selects one. */
  async importRecords(eventId: string, parser?: EstBackupRecordParser): Promise<EstBackupRecordImportReceiptDto> {
    const source = await this.files.chooseSource(parser?.extensions ?? this.supportedExtensions);
    if (!source) return { status: 'CANCELLED' };
    return this.captureSource(source, eventId, parser);
  }

  captureSource(
    source: SelectedEstBackupRecordFile,
    eventId: string,
    parser?: EstBackupRecordParser,
    journalReferenceId?: string,
  ): Extract<EstBackupRecordImportReceiptDto, { status: 'IMPORTED' }> {
    const parsers = parser ? new EstBackupRecordParserRegistry([parser]) : this.parsers;
    const journal = !parser && /\.xml$/i.test(source.fileName) ? readArchivedSeriesJournal(source.content) : undefined;
    const parsed = journal
      ? {
          format: 'SSMDB2_XML',
          records: [],
          sourceDescription: `${journal.sessions.length} sessions, ${journal.sessions.filter((s) => s.state === 'INCOMPLETE').length} incomplete`,
        }
      : parsers.parse(source.fileName, source.content);
    const receipt: Extract<EstBackupRecordImportReceiptDto, { status: 'IMPORTED' }> = {
      status: 'IMPORTED',
      fileName: source.fileName,
      sizeBytes: source.sizeBytes,
      sha256: source.sha256,
      format: parsed.format,
      sourceName: source.fileName,
      sourceReference: `${parsed.format}; ${source.sizeBytes} bytes; SHA-256 ${source.sha256}${parsed.sourceDescription ? `; ${parsed.sourceDescription}` : ''}`,
      records: [...parsed.records],
      ...(journal && { journal }),
    };
    const retained = this.sources.retain(eventId, source.content, receipt, journalReferenceId);
    return {
      ...receipt,
      journalReview: retained.journalReview,
      sourceId: retained.id,
      sourceReference: retained.sourceReference,
    };
  }
}
