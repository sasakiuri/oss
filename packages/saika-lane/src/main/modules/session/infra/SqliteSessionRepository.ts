// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

import Database from 'better-sqlite3';

import type { IAnnulledShotReader } from '@/main/modules/session/domain/IAnnulledShotReader';
import { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Session } from '@/main/modules/session/domain/Session';
import { SessionFactory } from '@/main/modules/session/domain/SessionFactory';
import type { SessionStorageData } from '@/main/modules/session/domain/SessionStorageSchema';
import { Shot } from '@/main/modules/session/domain/Shot';
import { withRepositoryErrorHandling } from '@/main/shared-infra/errors/withRepositoryErrorHandling';

import { SqliteShotTable } from './SqliteShotTable';

/** Lane writes only the values of the stored form; SessionFactory checks them again when it rebuilds a session. */
interface SessionRow {
  id: string;
  discipline: SessionStorageData['discipline'];
  mode: SessionStorageData['mode'];
  startedAt: string;
  finishedAt: string | null;
  scoringMode: string;
}

/** Stores sessions and shots in SQLite. A session leaves out the stored shots an official decision annulled. */
export class SqliteSessionRepository implements ISessionRepository {
  private readonly stmtUpsertSession: Database.Statement<[SessionRow]>;
  private readonly stmtSelectSession: Database.Statement<[string], SessionRow>;
  private readonly stmtSelectAllSessions: Database.Statement<[], SessionRow>;
  private readonly stmtDeleteSession: Database.Statement<[string]>;
  private readonly stmtFindActiveSession: Database.Statement<[], SessionRow>;
  private readonly stmtUpsertResetEpoch: Database.Statement<[sessionId: string, epoch: string]>;
  private readonly stmtReadResetEpoch: Database.Statement<[string], { epoch: string }>;
  private readonly shots: SqliteShotTable;

  constructor(
    private readonly db: Database.Database,
    private readonly annulledShots: IAnnulledShotReader,
  ) {
    this.shots = new SqliteShotTable(db);
    this.stmtUpsertResetEpoch = db.prepare(`
      INSERT INTO session_reset_epochs (session_id, epoch) VALUES (?, ?)
      ON CONFLICT(session_id) DO UPDATE SET epoch = excluded.epoch
    `);
    this.stmtReadResetEpoch = db.prepare('SELECT epoch FROM session_reset_epochs WHERE session_id = ?');
    this.stmtUpsertSession = db.prepare(`
      INSERT INTO sessions (id, discipline, mode, startedAt, finishedAt, scoringMode)
      VALUES (@id, @discipline, @mode, @startedAt, @finishedAt, @scoringMode)
      ON CONFLICT(id) DO UPDATE SET
        discipline = excluded.discipline,
        mode = excluded.mode,
        startedAt = excluded.startedAt,
        finishedAt = excluded.finishedAt,
        scoringMode = excluded.scoringMode
    `);

    this.stmtSelectSession = db.prepare(`
      SELECT id, discipline, mode, startedAt, finishedAt, scoringMode
      FROM sessions
      WHERE id = ?
    `);

    this.stmtSelectAllSessions = db.prepare(`
      SELECT id, discipline, mode, startedAt, finishedAt, scoringMode
      FROM sessions
      ORDER BY startedAt DESC
    `);

    this.stmtDeleteSession = db.prepare(`
      DELETE FROM sessions WHERE id = ?
    `);

    this.stmtFindActiveSession = db.prepare(`
      SELECT id, discipline, mode, startedAt, finishedAt, scoringMode
      FROM sessions
      WHERE finishedAt IS NULL
      LIMIT 1
    `);
  }

  async save(session: Session): Promise<void> {
    return this.saveSession(session, false);
  }

  async saveReset(session: Session): Promise<void> {
    return this.saveSession(session, true);
  }

  async readResetEpoch(sessionId: string): Promise<string | null> {
    return withRepositoryErrorHandling(
      async () => {
        const row = this.stmtReadResetEpoch.get(sessionId);
        return row?.epoch ?? null;
      },
      'REPOSITORY_ERROR',
      { sessionId, operation: 'readResetEpoch' },
    );
  }

  private async saveSession(session: Session, reset: boolean): Promise<void> {
    return withRepositoryErrorHandling(
      async () => {
        if (reset && (session.allShots.length !== 0 || session.finishedAt !== null))
          throw new Error('A reset must contain an active session with no shots');
        const saveTransaction = this.db.transaction(() => {
          // UPSERT into the sessions table
          this.writeSessionRow(session);

          // save() is a full replacement. Remove rows that are no longer
          // present before inserting the aggregate's current shot history.
          this.shots.deleteSession(session.id, this.annulledShots.annulledShotIds(session.id));

          // UPSERT into the shots table (all current shots)
          for (const shot of session.allShots) this.shots.upsert(session.id, shot);
          if (reset) this.stmtUpsertResetEpoch.run(session.id, randomUUID());
        });

        saveTransaction();
      },
      'REPOSITORY_ERROR',
      { sessionId: session.id, operation: reset ? 'saveReset' : 'save' },
    );
  }

  /** Saves session metadata and this shot without rewriting the shot history. */
  async saveShot(session: Session, shot: Shot): Promise<void> {
    return withRepositoryErrorHandling(
      async () => {
        const saveShotTransaction = this.db.transaction(() => {
          // UPSERT into the sessions table
          this.writeSessionRow(session);

          // UPSERT only the single shot
          this.shots.upsert(session.id, shot);
        });

        saveShotTransaction();
      },
      'REPOSITORY_ERROR',
      { sessionId: session.id, operation: 'saveShot' },
    );
  }

  private writeSessionRow(session: Session): void {
    this.stmtUpsertSession.run({
      id: session.id,
      discipline: session.discipline.value,
      mode: session.mode.value,
      startedAt: session.startedAt.toISOString(),
      finishedAt: session.finishedAt ? session.finishedAt.toISOString() : null,
      scoringMode: session.scoringMode,
    });
  }

  async findById(id: string): Promise<Session | null> {
    return withRepositoryErrorHandling(
      async () => {
        const sessionRow = this.stmtSelectSession.get(id);

        if (!sessionRow) {
          return null;
        }

        return this.reconstructSession(sessionRow);
      },
      'REPOSITORY_ERROR',
      { sessionId: id, operation: 'findById' },
    );
  }

  async findAll(): Promise<Session[]> {
    return withRepositoryErrorHandling(
      async () => {
        const sessionRows = this.stmtSelectAllSessions.all();
        return sessionRows.map((row) => this.reconstructSession(row));
      },
      'REPOSITORY_ERROR',
      { operation: 'findAll' },
    );
  }

  async delete(id: string): Promise<void> {
    return withRepositoryErrorHandling(
      async () => {
        // shots are also automatically deleted via ON DELETE CASCADE
        this.stmtDeleteSession.run(id);
      },
      'REPOSITORY_ERROR',
      { sessionId: id, operation: 'delete' },
    );
  }

  async findActive(): Promise<Session | null> {
    return withRepositoryErrorHandling(
      async () => {
        const sessionRow = this.stmtFindActiveSession.get();

        if (!sessionRow) {
          return null;
        }

        return this.reconstructSession(sessionRow);
      },
      'REPOSITORY_ERROR',
      { operation: 'findActive' },
    );
  }

  private reconstructSession(sessionRow: SessionRow): Session {
    const allShotsData = this.shots.readSession(sessionRow.id, this.annulledShots.annulledShotIds(sessionRow.id));

    // Even an empty series must be present between 1 and the last recorded series.
    let lastSeries = 0;
    for (const shot of allShotsData) if (shot.seriesNumber > lastSeries) lastSeries = shot.seriesNumber;
    const series = Array.from({ length: lastSeries }, (_, index) => ({ seriesNumber: index + 1 }));

    return SessionFactory.fromStorageData({
      id: sessionRow.id,
      discipline: sessionRow.discipline,
      mode: sessionRow.mode,
      series,
      allShots: allShotsData,
      startedAt: sessionRow.startedAt,
      finishedAt: sessionRow.finishedAt,
      scoringMode:
        sessionRow.scoringMode === 'RING' || sessionRow.scoringMode === 'DECIMAL' ? sessionRow.scoringMode : 'DECIMAL',
    });
  }
}
