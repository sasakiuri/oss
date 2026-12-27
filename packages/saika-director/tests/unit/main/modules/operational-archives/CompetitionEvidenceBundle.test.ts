import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import { createHash } from 'node:crypto';

import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { EstBackupSourceService } from '@/main/modules/est-backup-sources';
import { SqliteEstBackupSourceRepository } from '@/main/modules/est-backup-sources/infra/SqliteEstBackupSourceRepository';
import { localeOrderedJson } from '@/main/domain/localeOrderedJson';
import { CompetitionEvidenceBundleBuilder } from '@/main/modules/operational-archives';
import { SqliteCompetitionEvidenceSource } from '@/main/modules/operational-archives/infra/SqliteCompetitionEvidenceSource';
import { PublicationReviewPolicyService } from '@/main/modules/publication-review-policies';
import { SqlitePublicationReviewPolicyRepository } from '@/main/modules/publication-review-policies/infra/SqlitePublicationReviewPolicyRepository';

import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';
import { manualSigning } from '../../../../helpers/officialSigning';

/** Events of established codes: no profile review applies. */
const noProfileReview = {
  required: () => false,
  inspect: () => {
    throw new Error('No profile review applies');
  },
  certifierAppointment: () => null,
};

describe('CompetitionEvidenceBundleBuilder', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  it('collects every registered section against the current schema and produces stable hashes', () => {
    database = migratedDatabase();
    database.pragma('foreign_keys = ON');
    const championshipId = '11111111-1111-4111-8111-111111111111';
    const eventId = '22222222-2222-4222-8222-222222222222';
    database
      .prepare('INSERT INTO championships (id, name, date, venue) VALUES (?, ?, ?, ?)')
      .run(championshipId, 'ISSF Test', '2026-09-02', 'Range A');
    database
      .prepare(
        `INSERT INTO events (id, championship_id, name, event_type, round, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(eventId, championshipId, '10m Air Rifle', 'AR60', 'Qualification', 1);

    const policy = new PublicationReviewPolicyService(
      new SqlitePublicationReviewPolicyRepository(database),
      () => ({
        requireObservationReviews: true,
        requireIncidentReports: true,
        requireEquipmentChecksComplete: true,
        requireProtestCasesComplete: true,
        requireFinalRecoveriesComplete: true,
      }),
      () => true,
      manualSigning(),
      noProfileReview,
    );
    const settings = policy.get(eventId, 'QUALIFICATION');
    const entry = policy.save({
      eventId,
      resultScope: 'QUALIFICATION',
      mode: 'PINNED',
      settings: settings.effectiveSettings,
      expectedRevision: settings.revision,
      officialName: 'RTS official',
      reason: 'Event publication requirements',
    }).history[0]!;

    const content = '[{"key":"001","totalScore":630.1}]';
    const retained = new EstBackupSourceService(
      new SqliteEstBackupSourceRepository(database),
      (id) => id === eventId,
    ).retain(eventId, content, {
      status: 'IMPORTED',
      fileName: 'backup.json',
      sourceName: 'Memory export',
      sourceReference: 'Memory A',
      sizeBytes: Buffer.byteLength(content),
      sha256: createHash('sha256').update(content).digest('hex'),
      format: 'JSON',
      records: [{ key: '001', totalScore: 630.1 }],
    });
    const records = new SqliteChampionshipRecordReader(database);
    const source = new SqliteCompetitionEvidenceSource(database);
    const builder = new CompetitionEvidenceBundleBuilder('0.3.0', {
      now: () => new Date('2026-09-02T06:00:00.000Z'),
    });
    const build = () => builder.build(records.championship(championshipId)!, source.collect(championshipId));
    const first = build();
    const second = build();

    expect(first).toEqual(second);
    expect(first.bundleSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(first.sections.length).toBeGreaterThan(30);
    expect(first.sections.find((section) => section.id === 'events')).toMatchObject({ recordCount: 1 });
    expect(first.sections.find((section) => section.id === 'est-backup-sources')).toMatchObject({
      recordCount: 1,
      records: [{ id: retained.id, event_id: eventId, payload_json: JSON.stringify(retained) }],
    });
    expect(first.sections.find((section) => section.id === 'publication-review-policies')).toMatchObject({
      recordCount: 1,
      records: [{ event_id: eventId, payload_json: JSON.stringify(entry) }],
    });
    expect(first.sections.find((section) => section.id === 'athlete-identities')).toMatchObject({ recordCount: 0 });
    expect(first.sections.find((section) => section.id === 'athlete-sanction-decisions')).toMatchObject({
      recordCount: 0,
    });
    expect(first.sections.find((section) => section.id === 'qualification-malfunction-cases')).toMatchObject({
      recordCount: 0,
    });
    expect(first.sections.find((section) => section.id === 'qualification-malfunction-entries')).toMatchObject({
      recordCount: 0,
    });
    expect(first.sections.find((section) => section.id === 'post-competition-equipment-checks')).toMatchObject({
      recordCount: 0,
    });
    expect(first.sections.find((section) => section.id === 'post-competition-equipment-check-entries')).toMatchObject({
      recordCount: 0,
    });
    expect(first.sections.every((section) => section.sha256.length === 64)).toBe(true);
  });

  it('exports the selected team roster at filing and the later import as separate evidence', () => {
    const db = (database = migratedDatabase());
    db.pragma('foreign_keys = ON');
    for (const meet of ['selected', 'other']) {
      const event = 'event-' + meet;
      seedChampionship(db, { id: meet, name: meet, date: '2026-12-02', venue: 'Records office' });
      seedEvent(db, { id: event, championship_id: meet, name: 'Teams', event_type: 'AR60', round: 'Qualification' });
      for (const member of ['filed', 'waiting']) {
        seedParticipant(db, { id: member + meet, event_id: event, player_name: member, team_id: 'original' });
      }
      db.prepare(
        "INSERT INTO results(id,event_id,participant_id,player_name,relay_number,total_score,shots_detail) VALUES (?,?,?,'Filed member',1,10,'[10]')",
      ).run('result-' + meet, event, 'filed' + meet);
      db.prepare("UPDATE participants SET team_id='next' WHERE event_id=?").run(event);
      db.prepare('INSERT INTO participant_roster_imports(event_id,recorded_at,rows_json) VALUES (?,?,?)').run(
        event,
        '2026-12-02T10:00:00Z',
        JSON.stringify([
          { participantId: 'waiting' + meet, changes: [{ field: 'teamId', before: 'original', after: 'next' }] },
        ]),
      );
    }
    const sections = new SqliteCompetitionEvidenceSource(db).collect('selected');
    const rows = (id: string) => sections.find((s) => s.id === id)?.records;
    expect(rows('filed-team-entries')).toMatchObject([
      { event_id: 'event-selected', team_id: 'original', source_result_id: 'result-selected' },
    ]);
    expect(rows('team-composition-versions')).toMatchObject([
      {
        event_id: 'event-selected',
        team_id: 'original',
        revision: 1,
        source: 'FIRST_TEAM_RESULT',
        source_result_id: 'result-selected',
      },
    ]);
    expect(
      rows('team-composition-members')
        ?.map((row) => [row.event_id, row.team_id, row.revision, row.participant_id])
        .sort(),
    ).toEqual([
      ['event-selected', 'original', 1, 'filedselected'],
      ['event-selected', 'original', 1, 'waitingselected'],
    ]);
    const imports = rows('participant-roster-imports');
    expect(imports).toHaveLength(1);
    expect(JSON.parse(String(imports![0]!.rows_json))).toMatchObject([
      { participantId: 'waitingselected', changes: [{ field: 'teamId', before: 'original', after: 'next' }] },
    ]);
    expect(rows('participants')?.map((row) => row.team_id)).toEqual(['next', 'next']);
  });

  it('keeps the established evidence order, including stable ties, without rearranging the source', () => {
    const first = { value: 'Lane 2', recorded: true };
    const equal = { recorded: true, value: 'Lane 2' };
    const records = Object.freeze([
      first,
      { value: 'Lane 10', recorded: true },
      equal,
      { recorded: false, value: null },
    ]);
    const builder = new CompetitionEvidenceBundleBuilder('0.3.0', { now: () => new Date('2026-09-02T12:00:00Z') });
    const championship = { id: 'meet', name: 'Meet', date: '2026-09-02', venue: 'Range' };
    const section = builder.build(championship, [{ id: 'lanes', records }]).sections[0]!;
    const expected = [...records].sort((a, b) => localeOrderedJson(a).localeCompare(localeOrderedJson(b)));
    expect(section.records).toEqual(expected);
    expect(section.records.indexOf(first)).toBeLessThan(section.records.indexOf(equal));
    expect(section.sha256).toBe(createHash('sha256').update(localeOrderedJson(expected)).digest('hex'));
    expect(records[0]).toBe(first);
  });

  it('canonicalizes object keys recursively', () => {
    expect(localeOrderedJson({ z: 1, a: { y: 2, b: 3 } })).toBe('{"a":{"b":3,"y":2},"z":1}');
  });

  it('exports only the selected championship, its events and their participants', () => {
    database = migratedDatabase();
    for (const id of ['selected', 'other']) {
      seedChampionship(database, { id, name: id, date: '2026-09-02', venue: 'Range' });
      seedEvent(database, {
        id: `event-${id}`,
        championship_id: id,
        name: 'Qualification',
        event_type: 'AR60',
        round: 'Qualification',
      });
      seedParticipant(database, { id: `participant-${id}`, event_id: `event-${id}`, player_name: id });
    }

    const sections = new SqliteCompetitionEvidenceSource(database).collect('selected');
    for (const [sectionId, expectedId] of [
      ['championship', 'selected'],
      ['events', 'event-selected'],
      ['participants', 'participant-selected'],
    ]) {
      expect(sections.find((section) => section.id === sectionId)?.records.map((row) => row.id)).toEqual([expectedId]);
    }
  });
});
