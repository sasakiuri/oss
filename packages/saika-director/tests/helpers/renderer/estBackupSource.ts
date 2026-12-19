import type { EstBackupSourceDto, EstBackupSourceSummaryDto } from '@/shared/ipc/contracts';

/** Build the list summary and the corresponding full import from the same row. */
export function retainedBackup(id: string, fileName: string, importedAt: string) {
  const records = [{ key: '7', totalScore: 600 }];
  const csv = fileName.endsWith('.csv');
  const content = csv ? 'key,totalScore\n7,600\n' : JSON.stringify(records);
  const summary: EstBackupSourceSummaryDto = {
    id,
    eventId: 'event',
    fileName,
    importedAt,
    recordCount: records.length,
    sourceName: 'Retained memory',
    sourceReference: 'SHA-256 retained',
    sizeBytes: content.length,
    sha256: 'a'.repeat(64),
    recordsSha256: 'b'.repeat(64),
    format: csv ? 'CSV' : 'JSON',
  };
  const source: EstBackupSourceDto = { ...summary, content, records };
  return { summary, source };
}
