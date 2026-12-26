// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import { SqliteQualificationRecoveryAdjudicationRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryAdjudicationRepository';
import { SqliteSessionRepository } from '@/main/modules/session/infra/SqliteSessionRepository';
import { SqliteShotTable } from '@/main/modules/session/infra/SqliteShotTable';

/** The session repository and the recovery adjudications it reads annulled shots from, wired as composition does. */
export function sqliteSessionStorage(db: Database.Database) {
  const adjudications = new SqliteQualificationRecoveryAdjudicationRepository(db, new SqliteShotTable(db));
  return { adjudications, sessions: new SqliteSessionRepository(db, adjudications) };
}

/** The session repository wired as composition does. */
export function sqliteSessionRepository(db: Database.Database): SqliteSessionRepository {
  return sqliteSessionStorage(db).sessions;
}
