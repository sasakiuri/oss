// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type {
  RosterHistory,
  RosterImportCommit,
  RosterImportInput,
  RosterPreview,
  RosterReviewRow,
} from '@/shared/ipc/contracts';
import { parseRosterCsv } from '../application/parseRosterCsv';
import { participantFromRow } from '../application/planParticipantSave';
import { EventId } from '../domain/EventId';
import type { Participant } from '../domain/Participant';
import { SqliteParticipantRepository } from './SqliteParticipantRepository';

const values = (p: Participant): Record<string, string | null> => ({
  playerName: p.playerName,
  familyName: p.familyName,
  affiliation: p.affiliation,
  ...p.officialEntry,
});

function changes(before: Participant | undefined, after: Participant): RosterReviewRow['changes'] {
  const original = before && values(before);
  return Object.entries(values(after)).flatMap(([field, value]) => {
    const previous = original?.[field] ?? null;
    return previous === value ? [] : [{ field, before: previous, after: value }];
  });
}

function rosterSource(input: RosterImportInput) {
  if (!('source' in input)) return { csv: input.csv, file: null };
  const bytes = Buffer.from(input.source.base64, 'base64');
  if (bytes.toString('base64') !== input.source.base64) throw new Error('Invalid roster file content');
  let encoding: string = input.source.encoding;
  if (encoding === 'auto') {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    else encoding = 'utf-8';
  }
  try {
    const csv = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return { csv, file: { bytes, encoding, sha256: createHash('sha256').update(bytes).digest('hex') } };
  } catch {
    throw new Error('Could not decode this CSV. Select the encoding used by the source file.');
  }
}

/** Compares and applies a registration file against the same event ledger. */
export class ParticipantRosterImport {
  constructor(private readonly db: Database.Database) {}

  preview(input: RosterImportInput): RosterPreview {
    return this.db.transaction(() => this.plan(input).review)();
  }

  apply(input: RosterImportCommit): void {
    this.db.transaction(() => {
      const { review, planned, file } = this.plan(input);
      if (
        !planned.length &&
        (!file ||
          this.db
            .prepare('SELECT 1 FROM registration_originals WHERE event_id=? AND sha256=? AND encoding=?')
            .get(input.eventId, file.sha256, file.encoding))
      )
        return;
      if (review.digest !== input.digest)
        throw new Error('The roster changed. Preview the CSV again before applying it.');
      if (file) {
        this.db
          .prepare(
            `
          INSERT INTO registration_originals(championship_id,event_id,sha256,encoding,recorded_at,content)
          SELECT championship_id,id,?,?,?,? FROM events WHERE id=?
          ON CONFLICT(championship_id,event_id,sha256,encoding) DO NOTHING
        `,
          )
          .run(file.sha256, file.encoding, new Date().toISOString(), file.bytes, input.eventId);
      }
      if (!planned.length) return;
      new SqliteParticipantRepository(this.db).saveAll(planned.map((p) => p.participant));
      const bind = this.db.prepare(
        'UPDATE participants SET roster_row_id=? WHERE event_id=? AND id=? AND roster_row_id IS NULL',
      );
      for (const { row, participant } of planned)
        if (row.action === 'ADD' || row.action === 'LINK')
          bind.run(row.externalRowId, input.eventId, participant.id.value);
      const saved = planned.map(({ row, participant }) => ({
        ...row,
        participantId: participant.id.value,
        candidates: [],
      }));
      this.db
        .prepare('INSERT INTO participant_roster_imports(event_id,recorded_at,rows_json,source_sha256) VALUES(?,?,?,?)')
        .run(input.eventId, new Date().toISOString(), JSON.stringify(saved), file?.sha256 ?? null);
    })();
  }

  history({ eventId }: { eventId: string }): RosterHistory {
    const rows = this.db
      .prepare('SELECT recorded_at, rows_json FROM participant_roster_imports WHERE event_id=? ORDER BY sequence DESC')
      .all(eventId) as { recorded_at: string; rows_json: string }[];
    return {
      imports: rows.map((row) => ({
        recordedAt: row.recorded_at,
        rows: JSON.parse(row.rows_json) as RosterReviewRow[],
      })),
    };
  }

  private plan(input: RosterImportInput) {
    const { eventId } = input;
    const { csv, file } = rosterSource(input);
    if (!this.db.prepare('SELECT 1 FROM events WHERE id=?').get(eventId)) throw new Error('Roster event not found');
    const event = EventId.create(eventId);
    const existing = new SqliteParticipantRepository(this.db).findByEventId(eventId);
    const byId = new Map(existing.map((p) => [p.id.value, p]));
    const bindings = this.db
      .prepare('SELECT id, roster_row_id FROM participants WHERE event_id=? AND roster_row_id IS NOT NULL')
      .all(eventId) as { id: string; roster_row_id: string }[];
    const byKey = new Map(bindings.map((v) => [v.roster_row_id, v.id]));
    const keyById = new Map(bindings.map((v) => [v.id, v.roster_row_id]));
    const byIdentity = new Map<string, Participant[]>();
    for (const p of existing) {
      for (const key of identityHints(p)) {
        const candidates = byIdentity.get(key) ?? [];
        candidates.push(p);
        byIdentity.set(key, candidates);
      }
    }
    const targeted = new Set<string>();
    const planned: { row: RosterReviewRow; participant: Participant }[] = [];
    let nextOrder = existing.reduce((max, p) => Math.max(max, p.sortOrder + 1), 0);
    const rows = parseRosterCsv(csv).map((entry): RosterReviewRow => {
      const matched = byKey.get(entry.externalRowId);
      if (matched && entry.participantId && matched !== entry.participantId)
        throw new Error(`External row ${entry.externalRowId} is already linked to another participant`);
      const id = matched ?? entry.participantId;
      const before = id ? byId.get(id) : undefined;
      if (id) {
        if (!before) throw new Error(`Participant ${id} does not belong to this event`);
        if (!matched && keyById.has(id)) throw new Error(`Participant ${id} is already linked to another external row`);
        if (targeted.has(id)) throw new Error(`Multiple CSV rows refer to participant ${id}`);
        targeted.add(id);
      }
      const participant = participantFromRow(
        { ...entry, affiliation: entry.affiliation ?? before?.affiliation ?? '' },
        before?.sortOrder ?? nextOrder++,
        event,
        before,
      );
      const diff = changes(before, participant);
      const checkIdentity = !before || diff.some((c) => ['playerName', 'issfId', 'startNumber'].includes(c.field));
      const candidates = checkIdentity
        ? [...new Set(identityHints(participant).flatMap((key) => byIdentity.get(key) ?? []))].filter(
            (p) => p.id.value !== id,
          )
        : [];
      const row: RosterReviewRow = {
        externalRowId: entry.externalRowId,
        participantId: id ?? null,
        playerName: participant.playerName,
        action: !before ? 'ADD' : !matched ? 'LINK' : diff.length ? 'UPDATE' : 'UNCHANGED',
        changes: diff,
        candidates: candidates.map((p) => ({
          id: p.id.value,
          playerName: p.playerName,
          affiliation: p.affiliation,
          externalRowId: keyById.get(p.id.value) ?? null,
        })),
      };
      if (row.action !== 'UNCHANGED') planned.push({ row, participant });
      return row;
    });
    const last = this.db
      .prepare('SELECT MAX(sequence) AS sequence FROM participant_roster_imports WHERE event_id=?')
      .get(eventId) as { sequence: number | null };
    const digest = createHash('sha256')
      .update(
        JSON.stringify(
          file ? [eventId, last.sequence, rows, file.sha256, file.encoding] : [eventId, last.sequence, rows],
        ),
      )
      .digest('hex');
    return { review: { digest, rows }, planned, file };
  }
}

function identityHints(p: Participant): string[] {
  const keys = ['name:' + p.playerName.normalize('NFC').toLowerCase()];
  if (p.officialEntry.issfId) keys.push('issf:' + p.officialEntry.issfId.toLowerCase());
  if (p.officialEntry.startNumber) keys.push('number:' + p.officialEntry.startNumber);
  return keys;
}
