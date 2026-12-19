import type Database from 'better-sqlite3';
import type { IFiringPointAssignmentRepository } from '../domain/IFiringPointAssignmentRepository';
import { FiringPointAssignment } from '../domain/FiringPointAssignment';
import { FiringPointAssignmentId } from '../domain/FiringPointAssignmentId';
import { EventId } from '../domain/EventId';
import { ParticipantId } from '../domain/ParticipantId';

interface FiringPointAssignmentRow {
  id: string;
  event_id: string;
  relay_number: number;
  firing_point_number: number;
  participant_id: string;
}

export class SqliteFiringPointAssignmentRepository implements IFiringPointAssignmentRepository {
  constructor(private readonly db: Database.Database) {}
  /** Sharing a firing point across relays also requires the session to be verified. */
  sharedParticipantIds(eventId: string): ReadonlySet<string> {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT a.participant_id FROM firing_point_assignments a JOIN firing_point_assignments b
   ON b.event_id=a.event_id AND b.firing_point_number=a.firing_point_number AND b.participant_id<>a.participant_id
   WHERE a.event_id=?`,
      )
      .all(eventId) as { participant_id: string }[];
    return new Set(rows.map((row) => row.participant_id));
  }

  saveAll(assignments: FiringPointAssignment[]): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO firing_point_assignments (id, event_id, relay_number, firing_point_number, participant_id)
      VALUES (@id, @eventId, @relayNumber, @firingPointNumber, @participantId)
    `);
    const transaction = this.db.transaction((items: FiringPointAssignment[]) => {
      for (const a of items) {
        stmt.run({
          id: a.id.value,
          eventId: a.eventId.value,
          relayNumber: a.relayNumber,
          firingPointNumber: a.firingPointNumber,
          participantId: a.participantId.value,
        });
      }
    });
    transaction(assignments);
  }

  findByEventId(eventId: string): FiringPointAssignment[] {
    const stmt = this.db.prepare(
      'SELECT * FROM firing_point_assignments WHERE event_id = ? ORDER BY relay_number, firing_point_number',
    );
    const rows = stmt.all(eventId) as FiringPointAssignmentRow[];
    return rows.map((row) => this.toEntity(row));
  }

  findByEventIdAndRelay(eventId: string, relayNumber: number): FiringPointAssignment[] {
    const stmt = this.db.prepare(
      'SELECT * FROM firing_point_assignments WHERE event_id = ? AND relay_number = ? ORDER BY firing_point_number',
    );
    const rows = stmt.all(eventId, relayNumber) as FiringPointAssignmentRow[];
    return rows.map((row) => this.toEntity(row));
  }

  deleteByEventId(eventId: string): void {
    const stmt = this.db.prepare('DELETE FROM firing_point_assignments WHERE event_id = ?');
    stmt.run(eventId);
  }

  replaceByEventId(eventId: string, assignments: FiringPointAssignment[]): FiringPointAssignment[] {
    const position = (item: FiringPointAssignment) => `${item.relayNumber}:${item.firingPointNumber}`;
    return this.db.transaction(() => {
      const previous = new Map(this.findByEventId(eventId).map((row) => [position(row), row]));
      const additions: FiringPointAssignment[] = [];
      const saved = assignments.map((row) => {
        const key = position(row);
        const old = previous.get(key);
        if (old && old.participantId.value === row.participantId.value) {
          previous.delete(key);
          return old;
        }
        additions.push(row);
        return row;
      });
      const remove = this.db.prepare('DELETE FROM firing_point_assignments WHERE event_id = ? AND id = ?');
      for (const row of previous.values()) remove.run(eventId, row.id.value);
      this.saveAll(additions);
      return saved;
    })();
  }

  private toEntity(row: FiringPointAssignmentRow): FiringPointAssignment {
    return FiringPointAssignment.reconstruct(
      FiringPointAssignmentId.create(row.id),
      EventId.create(row.event_id),
      row.relay_number,
      row.firing_point_number,
      ParticipantId.create(row.participant_id),
    );
  }
}
