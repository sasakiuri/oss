import type Database from 'better-sqlite3';
import type { IParticipantRepository } from '../domain/IParticipantRepository';
import { Participant } from '../domain/Participant';
import { ParticipantId } from '../domain/ParticipantId';
import { EventId } from '../domain/EventId';

interface ParticipantRow {
  id: string;
  event_id: string;
  player_name: string;
  family_name: string | null;
  affiliation: string;
  logo_path: string | null;
  sort_order: number;
  start_number: string | null;
  issf_id: string | null;
  nation_code: string | null;
  gender: 'M' | 'F' | 'X' | 'UNSPECIFIED';
  entry_status: 'COMPETING' | 'RPO' | 'MQS' | 'OOC' | 'DNS' | 'DNF' | 'DSQ' | 'DQB';
  team_id: string | null;
  team_name: string | null;
}

export class SqliteParticipantRepository implements IParticipantRepository {
  constructor(private readonly db: Database.Database) {}

  save(participant: Participant): void {
    this.saveAll([participant]);
  }

  saveAll(participants: Participant[]): void {
    const stmt = this.db.prepare(`
      INSERT INTO participants (
        id, event_id, player_name, family_name, affiliation, logo_path, sort_order,
        start_number, issf_id, nation_code, gender, entry_status, team_id, team_name
      ) VALUES (
        @id, @eventId, @playerName, @familyName, @affiliation, @logoPath, @sortOrder,
        @startNumber, @issfId, @nationCode, @gender, @entryStatus, @teamId, @teamName
      )
      ON CONFLICT(id) DO UPDATE SET
        event_id = excluded.event_id,
        player_name = excluded.player_name,
        family_name = excluded.family_name,
        affiliation = excluded.affiliation,
        logo_path = excluded.logo_path,
        sort_order = excluded.sort_order,
        start_number = excluded.start_number,
        issf_id = excluded.issf_id,
        nation_code = excluded.nation_code,
        gender = excluded.gender,
        entry_status = excluded.entry_status,
        team_id = excluded.team_id,
        team_name = excluded.team_name
      WHERE participants.entry_status = excluded.entry_status OR NOT EXISTS (
        SELECT 1 FROM filed_qualification_entry_statuses f
        WHERE f.event_id=participants.event_id AND f.participant_id=participants.id
      )
    `);
    const transaction = this.db.transaction((items: Participant[]) => {
      for (const p of items) {
        const written = stmt.run({
          id: p.id.value,
          eventId: p.eventId.value,
          playerName: p.playerName,
          familyName: p.familyName,
          affiliation: p.affiliation,
          logoPath: p.logoPath,
          sortOrder: p.sortOrder,
          ...p.officialEntry,
        });
        if (!written.changes) {
          throw new Error(
            `The qualification result for ${p.playerName} already has a filed entry status. File an eligibility case for the proposed ${p.officialEntry.entryStatus} status before changing the official classification.`,
          );
        }
      }
    });
    transaction(participants);
  }

  findById(id: string): Participant | null {
    const stmt = this.db.prepare('SELECT * FROM participants WHERE id = ?');
    const row = stmt.get(id) as ParticipantRow | undefined;
    if (!row) return null;
    return this.toEntity(row);
  }

  findByEventId(eventId: string): Participant[] {
    const stmt = this.db.prepare('SELECT * FROM participants WHERE event_id = ? ORDER BY sort_order');
    const rows = stmt.all(eventId) as ParticipantRow[];
    return rows.map((row) => this.toEntity(row));
  }

  deleteByEventId(eventId: string): void {
    const stmt = this.db.prepare('DELETE FROM participants WHERE event_id = ?');
    stmt.run(eventId);
  }

  delete(id: string): void {
    const stmt = this.db.prepare('DELETE FROM participants WHERE id = ?');
    stmt.run(id);
  }

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  private toEntity(row: ParticipantRow): Participant {
    return Participant.reconstruct(
      ParticipantId.create(row.id),
      EventId.create(row.event_id),
      row.player_name,
      row.affiliation,
      row.logo_path,
      row.sort_order,
      row.family_name ?? row.player_name,
      {
        startNumber: row.start_number,
        issfId: row.issf_id,
        nationCode: row.nation_code,
        gender: row.gender,
        entryStatus: row.entry_status,
        teamId: row.team_id,
        teamName: row.team_name,
      },
    );
  }
}
