import type { BackupRecord } from './EstBackupComparator';
import type { EstBackupRecordParser } from './EstBackupRecordParser';
import { parseDelimitedRows } from '@/main/shared-infra/files/parseDelimitedRows';

import {
  BACKUP_DELIMITERS,
  BACKUP_DECIMAL_SEPARATORS,
  MAX_BACKUP_COLUMN_LENGTH,
  MAX_BACKUP_DETAIL_COLUMNS,
  DUPLICATE_BACKUP_COLUMN,
  hasDistinctBackupColumns,
  type EstBackupColumnMapping,
} from '@/shared/estBackupColumns';

/** Explicit mappings preserve exporter-specific column names without guessing a device protocol. */
export class ColumnMappedEstBackupRecordParser implements EstBackupRecordParser {
  static readonly format = 'MAPPED_DELIMITED_V1';
  readonly format = ColumnMappedEstBackupRecordParser.format;
  readonly extensions = ['.csv', '.tsv', '.txt'];
  readonly mapping: EstBackupColumnMapping;
  readonly sourceDescription: string;

  constructor(mapping: EstBackupColumnMapping) {
    if (!BACKUP_DELIMITERS.includes(mapping.delimiter)) throw new Error('Unsupported delimiter');
    if (!BACKUP_DECIMAL_SEPARATORS.includes(mapping.decimalSeparator)) throw new Error('Unsupported decimal separator');
    const column = (value: string) => {
      if (!value.trim() || value.trim().length > MAX_BACKUP_COLUMN_LENGTH)
        throw new Error(`Column names must contain 1 to ${MAX_BACKUP_COLUMN_LENGTH} characters`);
      return value.trim();
    };
    const columns = (values: readonly string[]) => {
      if (values.length > MAX_BACKUP_DETAIL_COLUMNS)
        throw new Error(`At most ${MAX_BACKUP_DETAIL_COLUMNS} detail columns are supported`);
      return Object.freeze(values.map(column));
    };
    this.mapping = Object.freeze({
      delimiter: mapping.delimiter,
      decimalSeparator: mapping.decimalSeparator,
      keyColumn: column(mapping.keyColumn),
      totalScoreColumn: column(mapping.totalScoreColumn),
      rankColumn: mapping.rankColumn === null ? null : column(mapping.rankColumn),
      ...(mapping.shotScoreColumns?.length ? { shotScoreColumns: columns(mapping.shotScoreColumns) } : {}),
      ...(mapping.seriesScoreColumns?.length ? { seriesScoreColumns: columns(mapping.seriesScoreColumns) } : {}),
    });
    if (!hasDistinctBackupColumns(this.mapping)) throw new Error(DUPLICATE_BACKUP_COLUMN);
    this.sourceDescription = `Mapping ${JSON.stringify(this.mapping)}`;
  }

  supports(fileName: string): boolean {
    return this.extensions.some((extension) => fileName.trim().toLowerCase().endsWith(extension));
  }

  parse(source: string): readonly BackupRecord[] {
    const rows = parseDelimitedRows(source.replace(/^\uFEFF/, ''), this.mapping.delimiter, 'The EST backup CSV').filter(
      (row) => row.some((field) => field.trim().length > 0),
    );
    if (rows.length < 2) throw new Error('The delimited backup requires a header and at least one record');
    const headers = rows[0]!.map((value) => value.trim());
    const locate = (name: string) => {
      const matches = headers.flatMap((header, index) => (header === name ? [index] : []));
      if (matches.length !== 1) throw new Error(`Expected exactly one column named "${name}"; found ${matches.length}`);
      return matches[0]!;
    };
    const keyIndex = locate(this.mapping.keyColumn);
    const scoreIndex = locate(this.mapping.totalScoreColumn);
    const rankIndex = this.mapping.rankColumn === null ? null : locate(this.mapping.rankColumn);
    const shotIndices = this.mapping.shotScoreColumns?.map(locate);
    const seriesIndices = this.mapping.seriesScoreColumns?.map(locate);
    return rows.slice(1).map((row, index) => {
      if (row.length !== headers.length)
        throw new Error(`Delimited record ${index + 1} has ${row.length} fields; expected ${headers.length}`);
      const score = row[scoreIndex]!.trim();
      const pattern =
        this.mapping.decimalSeparator === '.' ? /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/ : /^[+-]?(?:\d+(?:,\d+)?|,\d+)$/;
      if (!pattern.test(score))
        throw new Error(`Delimited record ${index + 1} has an invalid total score for the selected decimal separator`);
      const totalScore = Number(score.replace(',', '.'));
      if (!Number.isFinite(totalScore)) throw new Error(`Delimited record ${index + 1} has an invalid total score`);
      const rawRank = rankIndex === null ? '' : row[rankIndex]!.trim();
      const rank = rawRank ? Number(rawRank) : null;
      if (rank !== null && (!/^\d+$/.test(rawRank) || !Number.isSafeInteger(rank) || rank <= 0))
        throw new Error(`Delimited record ${index + 1} has an invalid rank`);
      const readDetails = (indices: readonly number[]) =>
        indices.map((columnIndex) => {
          const value = row[columnIndex]!.trim();
          const parsed = Number(value.replace(',', '.'));
          if (!pattern.test(value) || !Number.isFinite(parsed))
            throw new Error(`Delimited record ${index + 1} has an invalid detail score in ${headers[columnIndex]}`);
          return parsed;
        });
      return {
        key: row[keyIndex]!.trim(),
        rank,
        totalScore,
        ...(shotIndices ? { shotScores: readDetails(shotIndices) } : {}),
        ...(seriesIndices ? { seriesScores: readDetails(seriesIndices) } : {}),
      };
    });
  }
}
