import type Database from 'better-sqlite3';

import type {
  CompetitionEvidenceSection,
  CompetitionEvidenceSummary,
  EvidenceRecord,
  EvidenceScalar,
  ICompetitionEvidenceSource,
} from '../domain/CompetitionEvidenceBundle';

import { evidenceSectionQueries, type EvidenceSectionQuery } from './evidenceSectionQueries';

/** SQLite adapter kept outside the bundle builder so additional sources can replace or extend it. */
export class SqliteCompetitionEvidenceSource implements ICompetitionEvidenceSource {
  constructor(
    private readonly db: Database.Database,
    private readonly queries: readonly EvidenceSectionQuery[] = evidenceSectionQueries,
  ) {}

  getChampionship(championshipId: string): CompetitionEvidenceSummary | null {
    const row = this.db.prepare('SELECT id, name, date, venue FROM championships WHERE id = ?').get(championshipId) as
      CompetitionEvidenceSummary | undefined;
    return row ?? null;
  }

  collect(championshipId: string): readonly CompetitionEvidenceSection[] {
    return this.queries.map((query) => {
      try {
        return {
          id: query.id,
          records: (this.db.prepare(query.sql).all({ championshipId }) as Array<Record<string, unknown>>).map(toRecord),
        };
      } catch (error) {
        throw new Error(`Failed to collect evidence section ${query.id}`, { cause: error });
      }
    });
  }
}

function toRecord(row: Record<string, unknown>): EvidenceRecord {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, toScalar(value)]));
}

function toScalar(value: unknown): EvidenceScalar {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Uint8Array) return `base64:${Buffer.from(value).toString('base64')}`;
  throw new Error(`Unsupported SQLite evidence value: ${typeof value}`);
}
