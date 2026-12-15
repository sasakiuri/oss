import { describe, expect, it, vi } from 'vitest';

import {
  CanonicalJsonEstBackupRecordParser,
  ColumnMappedEstBackupRecordParser,
  EstBackupRecordImportService,
  EstBackupRecordParserRegistry,
  type IEstBackupRecordFileGateway,
} from '@/main/modules/est-backup-verification';
import type { IEstBackupSourceRetention } from '@/main/modules/est-backup-sources';

const SHA256 = 'a'.repeat(64);
const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE_ID = '22222222-2222-4222-8222-222222222222';

/** Retains every receipt under one source ID, as the source service would after its checks. */
function echoRetention() {
  return {
    retain: vi.fn<IEstBackupSourceRetention['retain']>((eventId, content, receipt) => ({
      ...receipt,
      id: SOURCE_ID,
      eventId,
      content,
      sourceReference: `EST_SOURCE:${SOURCE_ID}; ${receipt.sourceReference}`,
      recordsSha256: 'b'.repeat(64),
      recordCount: receipt.records.length,
      importedAt: '2026-09-01T00:00:00.000Z',
    })),
  };
}

describe('EstBackupRecordImportService', () => {
  it('uses an explicitly selected parser and retains its mapping with the original file hash', async () => {
    const files: IEstBackupRecordFileGateway = {
      chooseSource: vi.fn(async () => ({
        fileName: 'export.txt',
        content: 'Bib;Total\n001;630,1',
        sizeBytes: 19,
        sha256: SHA256,
      })),
    };
    const retention = echoRetention();
    const service = new EstBackupRecordImportService(
      files,
      new EstBackupRecordParserRegistry([new CanonicalJsonEstBackupRecordParser()]),
      retention,
    );
    const parser = new ColumnMappedEstBackupRecordParser({
      delimiter: ';',
      decimalSeparator: ',',
      keyColumn: 'Bib',
      totalScoreColumn: 'Total',
      rankColumn: null,
    });
    const result = await service.importRecords(EVENT_ID, parser);
    expect(retention.retain.mock.calls[0]?.[2]).toMatchObject({
      status: 'IMPORTED',
      records: [{ key: '001', rank: null, totalScore: 630.1 }],
      sourceReference: `MAPPED_DELIMITED_V1; 19 bytes; SHA-256 ${SHA256}; ${parser.sourceDescription}`,
    });
    expect(result).toMatchObject({
      sourceId: SOURCE_ID,
      sourceReference: `EST_SOURCE:${SOURCE_ID}; MAPPED_DELIMITED_V1; 19 bytes; SHA-256 ${SHA256}; ${parser.sourceDescription}`,
    });
    expect(files.chooseSource).toHaveBeenCalledWith(['.csv', '.tsv', '.txt']);
    await expect(service.importRecords(EVENT_ID)).rejects.toThrow('Unsupported EST backup file type');
  });
  it('retains the database snapshot separately from each participant’s series and detects the missing tail', () => {
    const row = (fields: Record<string, number>) =>
      '<row>' +
      Object.entries(fields)
        .map(([key, value]) => `<field name="${key}">${value}</field>`)
        .join('') +
      '</row>';
    const sessions = [1, 2].map((id) =>
      row({ ScheibenID: id, StarterlistenID: id, StartNr: 9, StandNr: 4, Trefferzahl: 2 }),
    );
    const entries = [
      [1, 1],
      [2, 1],
      [2, 2],
    ].map(([id, seq]) => row({ ScheibenID: id!, Stellung: 1, Treffer: seq! }));
    const content =
      '<mysqldump><database name="post_event"><table_data name="Scheiben">' +
      sessions.join('') +
      '</table_data><table_data name="Treffer">' +
      entries.join('') +
      '</table_data></database></mysqldump>';
    const service = new EstBackupRecordImportService(
      { chooseSource: vi.fn() },
      new EstBackupRecordParserRegistry([new CanonicalJsonEstBackupRecordParser()]),
      echoRetention(),
    );
    const receipt = service.captureSource(
      {
        fileName: 'archive.xml',
        content,
        sizeBytes: Buffer.byteLength(content),
        sha256: SHA256,
      },
      EVENT_ID,
    );
    expect(receipt).toMatchObject({
      records: [],
      journal: {
        database: 'post_event',
        sessions: [
          {
            listId: 1,
            startNumber: 9,
            expectedCount: 2,
            observedCount: 1,
            state: 'INCOMPLETE',
            series: [{ stage: 1, sequences: [1] }],
          },
          {
            listId: 2,
            startNumber: 9,
            expectedCount: 2,
            observedCount: 2,
            state: 'COMPLETE',
            series: [{ stage: 1, sequences: [1, 2] }],
          },
        ],
      },
    });
  });

  it('returns cancellation without invoking a parser', async () => {
    const files: IEstBackupRecordFileGateway = { chooseSource: vi.fn(async () => null) };
    const service = new EstBackupRecordImportService(
      files,
      new EstBackupRecordParserRegistry([new CanonicalJsonEstBackupRecordParser()]),
      echoRetention(),
    );

    await expect(service.importRecords(EVENT_ID)).resolves.toEqual({ status: 'CANCELLED' });
  });

  it('returns normalized records with raw-file provenance', async () => {
    const files: IEstBackupRecordFileGateway = {
      chooseSource: vi.fn(async () => ({
        fileName: 'range-a-independent.json',
        content: '[{"key":" 101 ","rank":1,"totalScore":630.1}]',
        sizeBytes: 49,
        sha256: SHA256,
      })),
    };
    const retention = echoRetention();
    const service = new EstBackupRecordImportService(
      files,
      new EstBackupRecordParserRegistry([new CanonicalJsonEstBackupRecordParser()]),
      retention,
    );

    const result = await service.importRecords(EVENT_ID);
    expect(retention.retain).toHaveBeenCalledWith(
      EVENT_ID,
      '[{"key":" 101 ","rank":1,"totalScore":630.1}]',
      {
        status: 'IMPORTED',
        fileName: 'range-a-independent.json',
        sizeBytes: 49,
        sha256: SHA256,
        format: 'JSON',
        sourceName: 'range-a-independent.json',
        sourceReference: `JSON; 49 bytes; SHA-256 ${SHA256}`,
        records: [{ key: '101', rank: 1, totalScore: 630.1 }],
      },
      undefined,
    );
    expect(result).toMatchObject({
      status: 'IMPORTED',
      sourceId: SOURCE_ID,
      sourceReference: `EST_SOURCE:${SOURCE_ID}; JSON; 49 bytes; SHA-256 ${SHA256}`,
    });
  });
});
