// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

import { SqliteEventSummaryReader } from '@/main/modules/championship/infra/SqliteEventSummaryReader';
import { SqliteFiringPointAssignmentRepository } from '@/main/modules/championship/infra/SqliteFiringPointAssignmentRepository';
import { SqliteParticipantRepository } from '@/main/modules/championship/infra/SqliteParticipantRepository';

/** The championship readers and repositories the composition passes to Start List and squadding services. */
export function championshipSources(database: Database.Database) {
  return {
    events: new SqliteEventSummaryReader(database),
    participants: new SqliteParticipantRepository(database),
    assignments: new SqliteFiringPointAssignmentRepository(database),
  };
}
