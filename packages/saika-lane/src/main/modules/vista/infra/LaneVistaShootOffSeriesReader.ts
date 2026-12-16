// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

/** Reads which shots of a session a shoot-off captured, and in which iteration. */
export class LaneVistaShootOffSeriesReader {
  private readonly select: Database.Statement;

  constructor(database: Database.Database) {
    this.select = database.prepare(`
      SELECT shoot_off.shot_id, shoot_off.iteration
      FROM competition_shoot_off_shot_outbox AS shoot_off
      JOIN shots ON shots.id = shoot_off.shot_id
      WHERE shoot_off.competition_id = ? AND shots.sessionId = ?
    `);
  }

  /** Maps each captured shot to its zero-based shoot-off series. */
  read(competitionId: string, sessionId: string): ReadonlyMap<string, number> {
    return new Map(
      (this.select.all(competitionId, sessionId) as Array<{ shot_id: string; iteration: number }>).map((row) => [
        row.shot_id,
        row.iteration - 1,
      ]),
    );
  }
}
