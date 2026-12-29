// SPDX-License-Identifier: Apache-2.0
import type { RulePackIdentity } from '@sasakiuri/saika-rules';
import { STARTING_ENTRY_STATUSES } from '@/shared/ipc/contracts/championship.contract';
import type Database from 'better-sqlite3';

import type {
  StartingEntryRecord,
  AssignedPointRecord,
  ChampionshipRecord,
  EventLabels,
  EventRecord,
  EventReferenceRecord,
  IChampionshipRecordReader,
  ParticipantEntryRecord,
  ParticipantRecord,
  ParticipantReferenceRecord,
} from '../domain/IChampionshipRecordReader';

export class SqliteChampionshipRecordReader implements IChampionshipRecordReader {
  private byParticipantId?: Database.Statement<[string], ParticipantRecord>;

  constructor(private readonly db: Database.Database) {}

  championship(championshipId: string): ChampionshipRecord | undefined {
    return this.db.prepare('SELECT id, name, date, venue FROM championships WHERE id = ?').get(championshipId) as
      ChampionshipRecord | undefined;
  }

  events(championshipId: string): EventRecord[] {
    return this.db
      .prepare(`${EVENT_RECORD} WHERE championship_id = ? ORDER BY sort_order, id`)
      .all(championshipId) as EventRecord[];
  }

  ruleEditionMatches(eventId: string, rulePack: RulePackIdentity): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM events WHERE id = ? AND rule_pack_id = ? AND rule_pack_schema_version = ? AND rule_pack_fingerprint_sha256 = ?`,
        )
        .get(eventId, rulePack.id, rulePack.schemaVersion, rulePack.fingerprint.value),
    );
  }

  event(eventId: string): EventRecord | undefined {
    return this.db.prepare(`${EVENT_RECORD} WHERE id = ?`).get(eventId) as EventRecord | undefined;
  }

  startingEntriesById(eventId: string): StartingEntryRecord[] {
    return this.db
      .prepare(
        `SELECT id, nation_code, team_id, entry_status
           FROM participants
           WHERE event_id = ? AND entry_status IN (${STARTING_ENTRY_STATUSES.map(() => '?').join(', ')})
           ORDER BY id`,
      )
      .all(eventId, ...STARTING_ENTRY_STATUSES) as StartingEntryRecord[];
  }
  assignedPointsByRelay(eventId: string): AssignedPointRecord[] {
    return this.db
      .prepare(
        `SELECT participant_id, relay_number, firing_point_number
           FROM firing_point_assignments WHERE event_id = ?
           ORDER BY relay_number, firing_point_number, participant_id`,
      )
      .all(eventId) as AssignedPointRecord[];
  }
  participantEntries(championshipId: string): ParticipantEntryRecord[] {
    return this.db
      .prepare(
        `SELECT p.player_name AS playerName, p.family_name AS familyName, p.start_number AS startNumber,
                p.issf_id AS issfId, p.nation_code AS nationCode
         FROM participants p JOIN events e ON e.id = p.event_id
         WHERE e.championship_id = ? ORDER BY e.sort_order, p.sort_order, p.id`,
      )
      .all(championshipId) as ParticipantEntryRecord[];
  }

  participantEntriesById(ids: readonly string[]) {
    const rows = this.db
      .prepare(
        `SELECT id,player_name AS playerName,family_name AS familyName,start_number AS startNumber,
        issf_id AS issfId,nation_code AS nationCode,entry_status AS entryStatus
        FROM participants WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(ids)) as (ParticipantEntryRecord & { id: string; entryStatus: string })[];
    return new Map(rows.map((row) => [row.id, row]));
  }

  participant(participantId: string): ParticipantRecord | undefined {
    // Vista reads one registration per lane on each refresh. Keep each read in the caller's transaction.
    this.byParticipantId ??= this.db.prepare(
      `SELECT id, event_id AS eventId, player_name AS playerName, affiliation, entry_status AS entryStatus
       FROM participants WHERE id = ?`,
    );
    return this.byParticipantId.get(participantId);
  }

  eventLabels(eventId: string): EventLabels | undefined {
    return this.db
      .prepare(
        `SELECT e.name, c.name championship FROM events e JOIN championships c ON c.id = e.championship_id WHERE e.id = ?`,
      )
      .get(eventId) as EventLabels | undefined;
  }

  eventReference(eventId: string): EventReferenceRecord | undefined {
    return this.db
      .prepare('SELECT id AS eventId, championship_id AS championshipId, name AS eventName FROM events WHERE id = ?')
      .get(eventId) as EventReferenceRecord | undefined;
  }

  participantReference(participantId: string): ParticipantReferenceRecord | undefined {
    return this.db.prepare(`${PARTICIPANT_REFERENCE} WHERE p.id = ?`).get(participantId) as
      ParticipantReferenceRecord | undefined;
  }

  eventParticipantReferences(eventId: string): ParticipantReferenceRecord[] {
    return this.db
      .prepare(`${PARTICIPANT_REFERENCE} WHERE e.id = ? ORDER BY p.sort_order, p.id`)
      .all(eventId) as ParticipantReferenceRecord[];
  }

  championshipParticipantReferences(championshipId: string): ParticipantReferenceRecord[] {
    return this.db
      .prepare(`${PARTICIPANT_REFERENCE} WHERE e.championship_id = ? ORDER BY e.sort_order, e.id, p.sort_order, p.id`)
      .all(championshipId) as ParticipantReferenceRecord[];
  }
}

const EVENT_RECORD = `SELECT id, name, event_type AS eventType, round, sort_order AS sortOrder,
  rule_pack_id AS rulePackId, rule_pack_fingerprint_sha256 AS rulePackFingerprint FROM events`;

const PARTICIPANT_REFERENCE = `
  SELECT p.id AS participantId, e.id AS eventId, e.name AS eventName, e.event_type AS eventType, e.round,
         e.championship_id AS championshipId, p.player_name AS playerName, p.issf_id AS issfId,
         p.start_number AS startNumber, p.gender, p.entry_status AS entryStatus
  FROM participants p JOIN events e ON e.id = p.event_id`;
