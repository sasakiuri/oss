// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { ParticipantRosterImportService } from '@/main/modules/championship/application/ParticipantRosterImportService';
import { SqliteParticipantRosterRepository } from '@/main/modules/championship/infra/SqliteParticipantRosterRepository';
import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';

let db: Database.Database;
let desk: ParticipantRosterImportService;
const eventId = randomUUID();
const otherEvent = randomUUID();
const csv =
  'externalRowId,playerName,affiliation,startNumber,nationCode\r\n001,"Lee, Aya",Club A,007,jpn\r\n002,"Lee, Aya",Club B,008,JPN';
beforeEach(() => {
  db = migratedDatabase();
  const championshipId = randomUUID();
  seedChampionship(db, { id: championshipId, name: 'Registration', date: '2026-12-02', venue: 'Office' });
  for (const id of [eventId, otherEvent])
    seedEvent(db, {
      id,
      championship_id: championshipId,
      name: 'Roster',
      event_type: 'BR60S',
      round: 'Qualification',
      sort_order: 0,
    });
  desk = new ParticipantRosterImportService(new SqliteParticipantRosterRepository(db));
});
afterEach(() => db.close());
const preview = (source: string) => desk.preview({ eventId, csv: source });
const apply = (source: string, digest = preview(source).digest) => desk.apply({ eventId, csv: source, digest });
const imported = () =>
  db
    .prepare(
      'SELECT id, player_name, affiliation, start_number, nation_code FROM participants WHERE event_id = ? ORDER BY sort_order',
    )
    .all(eventId);

it('previews without writing, preserves duplicate names, and repeats decoded equivalent CSV by external row ID', () => {
  const review = preview(csv);
  expect(review.rows.map((row) => row.action)).toEqual(['ADD', 'ADD']);
  expect(imported()).toEqual([]);
  apply(csv, review.digest);
  const saved = imported();
  expect(saved).toHaveLength(2);
  expect(saved[0]).toMatchObject({ player_name: 'Lee, Aya', start_number: '007', nation_code: 'JPN' });
  expect(preview('externalRowId,playerName\n003,"Lee, Aya"').rows[0]?.candidates.map((p) => p.externalRowId)).toEqual([
    '001',
    '002',
  ]);
  const equivalent =
    '\uFEFFplayerName,nationCode,externalRowId,startNumber,affiliation\n"Lee, Aya",jpn,002,008,Club B\n"Lee, Aya",JPN,001,007,Club A\n';
  expect(preview(equivalent).rows.map((row) => row.action)).toEqual(['UNCHANGED', 'UNCHANGED']);
  apply(csv, review.digest);
  apply(equivalent);
  expect(imported()).toEqual(saved);
  expect(desk.history({ eventId }).imports).toHaveLength(1);
  expect(desk.preview({ eventId: otherEvent, csv }).rows.map((row) => row.action)).toEqual(['ADD', 'ADD']);
});

it('checks the reviewed values again on commit, preserves omitted rows and fields, and rolls a failed batch back', () => {
  apply(csv);
  const correction = 'externalRowId,playerName,affiliation\n001,"Lee, Aya",New club';
  const review = preview(correction);
  expect(review.rows[0]?.changes).toEqual([{ field: 'affiliation', before: 'Club A', after: 'New club' }]);
  db.prepare("UPDATE participants SET affiliation='Desk edit' WHERE roster_row_id='001'").run();
  expect(() => apply(correction, review.digest)).toThrow(/preview/i);
  expect(preview(correction).rows[0]?.changes[0]?.before).toBe('Desk edit');
  const before = imported();
  db.exec(
    "CREATE TRIGGER fail_second BEFORE UPDATE ON participants WHEN OLD.roster_row_id='002' BEGIN SELECT RAISE(ABORT,'test refusal'); END;",
  );
  expect(() => apply(correction + '\n002,"Lee, Aya",Other')).toThrow(/test refusal/);
  expect(imported()).toEqual(before);
  expect(desk.history({ eventId }).imports).toHaveLength(1);
  apply(correction);
  expect(imported()[0]).toMatchObject({ affiliation: 'New club', start_number: '007' });
  expect(imported()[1]).toEqual(before[1]);
  expect(desk.history({ eventId }).imports[0]?.rows[0]?.changes).toEqual([
    { field: 'affiliation', before: 'Desk edit', after: 'New club' },
  ]);
});

it('shows possible existing identities and binds only the chosen event participant', () => {
  const id = randomUUID();
  seedParticipant(db, { id, event_id: eventId, player_name: 'Aya', affiliation: 'Original' });
  const unlinked = 'externalRowId,playerName\n00A,Aya';
  expect(preview(unlinked).rows[0]).toMatchObject({ action: 'ADD', candidates: [{ id, playerName: 'Aya' }] });
  const linked = unlinked.replace('playerName', 'playerName,participantId') + ',' + id;
  expect(preview(linked).rows[0]?.action).toBe('LINK');
  apply(linked);
  expect(imported()).toEqual([expect.objectContaining({ id, affiliation: 'Original' })]);
  expect(preview(linked).rows[0]?.action).toBe('UNCHANGED');
  expect(() => desk.preview({ eventId: otherEvent, csv: linked })).toThrow(/participant/i);
  expect(() => preview(linked.replace('00A', '00B'))).toThrow(/already linked/i);
  expect(() => preview(unlinked + '\n00A,Someone')).toThrow(/duplicate/i);
  expect(() => preview(unlinked.replace('externalRowId', 'typo'))).toThrow(/column/i);
});

it('keeps external identifiers opaque while comparing normalized display and official entry values', () => {
  const id1 = 'A\u0301';
  const id2 = '\u00c1';
  const source = [
    'externalRowId,playerName,familyName,gender,entryStatus,nationCode,issfId,teamId,teamName',
    [id1, 'Andre\u0301', 'A', 'f', 'rpo', 'jp', '0012', 'T1', 'Club'].join(','),
    [id2, 'André', 'B', 'x', 'competing', 'jp', '0013', 'T2', 'Other'].join(','),
  ].join('\n');
  apply(source);
  expect(
    preview(source.normalize('NFC').replace(id2 + ',André,A', id1 + ',André,A')).rows.map((r) => r.action),
  ).toEqual(['UNCHANGED', 'UNCHANGED']);
  expect(
    db.prepare('SELECT roster_row_id,team_id,entry_status,issf_id FROM participants ORDER BY sort_order').all(),
  ).toEqual([
    { roster_row_id: id1, team_id: 'T1', entry_status: 'RPO', issf_id: '0012' },
    { roster_row_id: id2, team_id: 'T2', entry_status: 'COMPETING', issf_id: '0013' },
  ]);
  expect(() => apply('externalRowId,playerName,nationCode\n1,Unknown,invalid')).toThrow(/nationCode/);
  expect(() => apply('externalRowId,playerName\n1,"unclosed')).toThrow(/unterminated/);
  expect(desk.history({ eventId }).imports).toHaveLength(1);
});

it('keeps a filed classification and rolls back the other CSV rows when its change requires an eligibility decision', () => {
  const initial = 'externalRowId,playerName,affiliation,entryStatus\na,A,Club A,COMPETING\nb,B,Club B,RPO';
  apply(initial);
  const participant = db
    .prepare("SELECT id FROM participants WHERE roster_row_id='b' AND event_id=?")
    .pluck()
    .get(eventId);
  db.prepare(
    "INSERT INTO results(id,event_id,participant_id,player_name,relay_number,total_score,shots_detail) VALUES(?,?,?,'B',1,100,'[]')",
  ).run(randomUUID(), eventId, participant);
  const before = imported();
  const proposal = initial.replace('Club A,COMPETING', 'New club,COMPETING').replace('Club B,RPO', 'Club B,OOC');
  expect(() => apply(proposal)).toThrow(/file an eligibility case/i);
  expect(imported()).toEqual(before);
  expect(desk.history({ eventId }).imports).toHaveLength(1);
  expect(
    db
      .prepare('SELECT entry_status FROM filed_qualification_entry_statuses WHERE participant_id=?')
      .pluck()
      .get(participant),
  ).toBe('RPO');
  const allowed = initial.replace('Club A,COMPETING', 'Club A,OOC');
  apply(allowed);
  expect(
    db.prepare("SELECT entry_status FROM participants WHERE roster_row_id='a' AND event_id=?").pluck().get(eventId),
  ).toBe('OOC');
});

it('retains the reviewed file bytes in the championship evidence after its event is deleted', () => {
  const bytes = Buffer.from('\ufeff' + csv, 'utf16le');
  const input = { eventId, source: { encoding: 'auto' as const, base64: bytes.toString('base64') } };
  const digest = desk.preview(input).digest;
  const alternative = { ...input, source: { ...input.source, base64: Buffer.from(csv).toString('base64') } };
  expect(() => desk.apply({ ...alternative, digest })).toThrow(/Preview/);
  desk.apply({ ...input, digest });
  desk.apply({ ...input, digest });
  const sha = createHash('sha256').update(bytes).digest('hex');
  expect(db.prepare('SELECT source_sha256 FROM participant_roster_imports').pluck().all()).toEqual([sha]);
  db.prepare('DELETE FROM events WHERE id=?').run(eventId);
  expect(db.prepare('SELECT event_id,sha256,encoding,content FROM registration_originals').all()).toEqual([
    { event_id: eventId, sha256: sha, encoding: 'utf-16le', content: bytes },
  ]);
});
