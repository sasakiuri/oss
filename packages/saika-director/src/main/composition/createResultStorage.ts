// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';
import { SqliteFiringPointAssignmentRepository } from '@/main/modules/championship/infra/SqliteFiringPointAssignmentRepository';
import { SqliteResultCompetitionScope } from '@/main/modules/results/infra/SqliteResultCompetitionScope';
import { SqliteCompetitionShotJournal } from '@/main/modules/mqtt/infra/SqliteCompetitionShotJournal';
import { SqliteResultRepository } from '@/main/modules/results/infra/SqliteResultRepository';

/** Filing and observation review share the same session and assignment readers. */
export function createResultStorage(database: Database.Database) {
  const competitionShotJournal = new SqliteCompetitionShotJournal(database);
  const firingPointAssignmentRepository = new SqliteFiringPointAssignmentRepository(database);
  const resultCompetitionScope = new SqliteResultCompetitionScope(
    database,
    competitionShotJournal,
    firingPointAssignmentRepository,
  );
  const resultRepository = new SqliteResultRepository(database, resultCompetitionScope);
  return { competitionShotJournal, firingPointAssignmentRepository, resultCompetitionScope, resultRepository };
}
