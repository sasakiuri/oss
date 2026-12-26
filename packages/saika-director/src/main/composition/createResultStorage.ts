// SPDX-License-Identifier: Apache-2.0
import { SqliteEventResultRows } from '@/main/modules/results/infra/SqliteEventResultRows';
import { SqliteMixedTeamFinalResultRepository } from '@/main/modules/team-results/infra/SqliteMixedTeamFinalResultRepository';
import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import { SqliteFinalControlRepository } from '@/main/modules/final-control/infra/SqliteFinalControlRepository';
import { SqliteMixedTeamFinalControlRepository } from '@/main/modules/mixed-team-final-control/infra/SqliteMixedTeamFinalControlRepository';
import { SqliteFinalOperationRepository } from '@/main/modules/final-operations/infra/SqliteFinalOperationRepository';
import type Database from 'better-sqlite3';
import { SqliteFiringPointAssignmentRepository } from '@/main/modules/championship/infra/SqliteFiringPointAssignmentRepository';
import { SqliteResultCompetitionScope } from '@/main/modules/results/infra/SqliteResultCompetitionScope';
import { SqliteCompetitionShotJournal } from '@/main/modules/mqtt/infra/SqliteCompetitionShotJournal';
import { SqliteResultRepository } from '@/main/modules/results/infra/SqliteResultRepository';

/** Filing and observation review share the same session and assignment readers. */
export function createResultStorage(database: Database.Database) {
  const mixedTeamFinalResultRepository = new SqliteMixedTeamFinalResultRepository(database);
  const championshipRecordReader = new SqliteChampionshipRecordReader(database);
  const finalControlRepository = new SqliteFinalControlRepository(database);
  const mixedTeamFinalControlRepository = new SqliteMixedTeamFinalControlRepository(database);
  const finalOperationRepository = new SqliteFinalOperationRepository(database);
  const eventResultRows = new SqliteEventResultRows(database, championshipRecordReader, mixedTeamFinalResultRepository);
  const competitionShotJournal = new SqliteCompetitionShotJournal(database);
  const firingPointAssignmentRepository = new SqliteFiringPointAssignmentRepository(database);
  const resultCompetitionScope = new SqliteResultCompetitionScope(
    database,
    competitionShotJournal,
    firingPointAssignmentRepository,
    [finalOperationRepository, finalControlRepository, mixedTeamFinalControlRepository, mixedTeamFinalResultRepository],
  );
  const resultRepository = new SqliteResultRepository(database, resultCompetitionScope);
  return {
    finalOperationRepository,
    eventResultRows,
    mixedTeamFinalResultRepository,
    championshipRecordReader,
    finalControlRepository,
    mixedTeamFinalControlRepository,
    competitionShotJournal,
    firingPointAssignmentRepository,
    resultCompetitionScope,
    resultRepository,
  };
}
