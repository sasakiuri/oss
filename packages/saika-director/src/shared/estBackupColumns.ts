export const BACKUP_DELIMITERS = [',', ';', '\t'] as const;
export const BACKUP_DECIMAL_SEPARATORS = ['.', ','] as const;
export const MAX_BACKUP_COLUMN_LENGTH = 100;
export const MAX_BACKUP_DETAIL_COLUMNS = 1000;
export const DUPLICATE_BACKUP_COLUMN = 'Select different columns for key, total score, and rank';

export interface EstBackupColumnMapping {
  readonly delimiter: (typeof BACKUP_DELIMITERS)[number];
  readonly decimalSeparator: (typeof BACKUP_DECIMAL_SEPARATORS)[number];
  readonly keyColumn: string;
  readonly totalScoreColumn: string;
  readonly rankColumn: string | null;
  readonly shotScoreColumns?: readonly string[];
  readonly seriesScoreColumns?: readonly string[];
}

/** Each selected column must have a distinct name after trimming. */
export function hasDistinctBackupColumns(mapping: EstBackupColumnMapping): boolean {
  const columns = [
    mapping.keyColumn,
    mapping.totalScoreColumn,
    mapping.rankColumn,
    ...(mapping.shotScoreColumns ?? []),
    ...(mapping.seriesScoreColumns ?? []),
  ].filter((column) => column !== null);
  return new Set(columns).size === columns.length;
}
