// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import { SqliteFiringPointAssignmentRepository } from '@/main/modules/championship/infra/SqliteFiringPointAssignmentRepository';
import { SqliteParticipantRepository } from '@/main/modules/championship/infra/SqliteParticipantRepository';

/** The championship readers and repositories the composition passes to Start List and squadding services. */
export function championshipSources(database: Database.Database) {
  return {
    events: new SqliteChampionshipRecordReader(database),
    participants: new SqliteParticipantRepository(database),
    assignments: new SqliteFiringPointAssignmentRepository(database),
  };
}
