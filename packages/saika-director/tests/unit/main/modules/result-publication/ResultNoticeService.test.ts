import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it } from 'vitest';
import type Database from 'better-sqlite3';

import { migratedDatabase } from '../../../../helpers/database';
import { ResultNoticeService } from '@/main/modules/result-publication/application/ResultNoticeService';
import { SqliteResultNoticeRepository } from '@/main/modules/result-publication/infra/SqliteResultNoticeRepository';

let db: Database.Database;
afterEach(() => db?.close());

it('distinguishes a preliminary email and an official final posting with the same result hash, retaining paper follow-up', () => {
  db = migratedDatabase();
  const eventId = crypto.randomUUID(),
    championshipId = crypto.randomUUID();
  db.prepare('INSERT INTO championships(id,name,date,venue) VALUES(?,?,?,?)').run(
    championshipId,
    'Meet',
    '2026-09-01',
    'Office',
  );
  db.prepare('INSERT INTO events(id,championship_id,name,event_type,round,sort_order) VALUES(?,?,?,?,?,?)').run(
    eventId,
    championshipId,
    'Event',
    'BR60S',
    'Qualification',
    1,
  );
  const scope = { eventId, resultScope: 'QUALIFICATION' as const };
  const add = db.prepare('INSERT INTO result_publication_entries VALUES(?,?,?,?,?,?,?)');
  const preliminary = crypto.randomUUID(),
    final = crypto.randomUUID(),
    revision = 'a'.repeat(64);
  const time = '2026-09-01T10:00:00.000Z',
    later = '2026-09-01T12:00:00.000Z';
  add.run(
    preliminary,
    eventId,
    scope.resultScope,
    'PRELIMINARY_PUBLISHED',
    preliminary,
    JSON.stringify({ snapshotRevision: revision, postedAt: time }),
    time,
  );
  const register = new ResultNoticeService(
    new SqliteResultNoticeRepository(db),
    new SqliteChampionshipRecordReader(db),
    () => new Date('2026-09-02T00:00:00Z'),
  );
  const email = { ...scope, publicationId: preliminary, channel: 'EMAIL' as const, officialPosting: false };
  const board = {
    ...scope,
    snapshotRevision: revision,
    checkedAt: time,
    state: 'PRELIMINARY' as const,
    postedAt: time,
    protestEndsAt: null,
    results: [],
  };
  expect(() => register.prepare(email, { ...board, state: 'REVIEW_REQUIRED' })).toThrow('require review');
  const first = register.prepare(email, board);
  expect(register.prepare(email, board).sha256).toBe(first.sha256);
  expect(db.prepare('SELECT COUNT(*) AS n FROM result_notice_files').get()).toEqual({ n: 1 });
  expect(first).toMatchObject({
    purpose: 'PRELIMINARY_RESULTS',
    version: 1,
    officialPosting: false,
    snapshotRevision: revision,
  });
  expect(register.read(scope).records).toEqual([]);
  const delivery = {
    ...email,
    artifactSha256: first.sha256,
    id: crypto.randomUUID(),
    kind: 'DELIVERY' as const,
    audience: 'Team offices',
    reference: 'Sent folder #2',
    occurredAt: time,
    recordedBy: 'Registrar',
  };
  expect(() => register.record({ ...delivery, channel: 'PRINT' }, null)).toThrow('does not match');
  register.record(delivery, null);
  register.record(delivery, null);
  expect(register.read(scope).records).toHaveLength(1);
  expect(() => register.record({ ...delivery, reference: 'Other' }, null)).toThrow('different');
  add.run(
    final,
    eventId,
    scope.resultScope,
    'OFFICIAL_PUBLISHED',
    preliminary,
    JSON.stringify({ snapshotRevision: revision }),
    later,
  );
  const paper = {
    ...scope,
    publicationId: final,
    channel: 'PRINT' as const,
    officialPosting: true,
    designationReference: 'Noticeboard order',
  };
  expect(register.notice(paper)).toMatchObject({
    purpose: 'FINAL_RESULTS',
    version: 2,
    officialPosting: true,
    snapshotRevision: revision,
  });
  expect(() => register.notice(email)).toThrow('newer');
  expect(() => register.notice({ ...paper, designationReference: undefined })).toThrow('designation');
  const update = {
    ...scope,
    id: crypto.randomUUID(),
    kind: 'FOLLOW_UP' as const,
    deliveryId: delivery.id,
    outcome: 'REPLACEMENT_SENT' as const,
    replacementPublicationId: final,
    reference: 'New email #3',
    occurredAt: later,
    recordedBy: 'Registrar',
  };
  expect(() => register.record({ ...update, replacementPublicationId: preliminary }, null)).toThrow('later edition');
  register.record(update, null);
  expect(register.read(scope).records).toHaveLength(2);
  expect(() => db.exec('DELETE FROM result_notice_records')).toThrow('append-only');
  expect(db.prepare('SELECT COUNT(*) AS n FROM result_publication_entries').get()).toEqual({ n: 2 });
});
