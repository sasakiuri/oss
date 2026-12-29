import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it } from 'vitest';
import type Database from 'better-sqlite3';

import { migratedDatabase } from '../../../../helpers/database';
import { ResultNoticeService } from '@/main/modules/result-publication/application/ResultNoticeService';
import { SqliteResultNoticeRepository } from '@/main/modules/result-publication/infra/SqliteResultNoticeRepository';

let db: Database.Database;
afterEach(() => db?.close());

function createRegister(time = '2026-09-01T10:00:00.000Z', now = new Date('2026-09-02T00:00:00Z')) {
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
  const later = '2026-09-01T12:00:00.000Z';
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
    () => now,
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
  return { register, scope, email, board, time, later, add, preliminary, final, eventId, revision };
}

it('distinguishes a preliminary email and an official final posting with the same result hash, retaining paper follow-up', () => {
  const { register, scope, email, board, time, later, add, preliminary, final, eventId, revision } = createRegister();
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

const at = (fraction: string) => `2026-09-01T10:00:00.${fraction}Z`;

function delivery(email: ReturnType<typeof createRegister>['email'], occurredAt: string) {
  return {
    ...email,
    id: crypto.randomUUID(),
    kind: 'DELIVERY' as const,
    audience: 'Team offices',
    reference: 'Sent folder',
    recordedBy: 'Registrar',
    occurredAt,
  };
}

it('compares publication, file and recorder times at the precision of the received notice', () => {
  const { register, email, board, scope } = createRegister(at('1234'));
  const first = delivery(email, at('1233999'));
  expect(() => register.record({ ...first, occurredAt: '2026-09-01T10:00:00.1234+00:00' }, null)).toThrow(
    'actual time',
  );
  expect(() => register.record(first, null)).toThrow('actual time');
  const file = register.prepare(email, { ...board, checkedAt: at('1235') });
  const withFile = { ...first, artifactSha256: file.sha256 };
  expect(() => register.record({ ...withFile, occurredAt: at('1234999') }, null)).toThrow('actual time');
  expect(() => register.record({ ...first, occurredAt: '2026-09-02T00:00:00.000001Z' }, null)).toThrow('actual time');
  expect(register.read(scope).records).toEqual([]);
  const accepted = { ...withFile, occurredAt: at('1235000') };
  register.record(accepted, null);
  register.record({ ...accepted, occurredAt: at('1235') }, null);
  expect(register.read(scope).records.map((r) => r.occurredAt)).toEqual([at('1235')]);
  expect(() => register.record({ ...accepted, occurredAt: at('12351') }, null)).toThrow('different');
});

it('does not let follow-ups precede the delivery or the replacement edition within one millisecond', () => {
  const { register, email, scope, add, final, eventId, preliminary, revision } = createRegister();
  const original = delivery(email, at('0002'));
  register.record(original, null);
  const followUp = {
    ...scope,
    id: crypto.randomUUID(),
    kind: 'FOLLOW_UP' as const,
    deliveryId: original.id,
    outcome: 'RECIPIENT_NOTIFIED' as const,
    reference: 'Call',
    recordedBy: 'Registrar',
    occurredAt: at('0001'),
  };
  expect(() => register.record(followUp, null)).toThrow('actual time');
  add.run(
    final,
    eventId,
    scope.resultScope,
    'OFFICIAL_PUBLISHED',
    preliminary,
    JSON.stringify({ snapshotRevision: revision }),
    at('0004'),
  );
  const replacement = {
    ...followUp,
    outcome: 'REPLACEMENT_SENT' as const,
    replacementPublicationId: final,
    occurredAt: at('0003'),
  };
  expect(() => register.record(replacement, null)).toThrow('actual time');
  register.record({ ...replacement, occurredAt: at('0004') }, null);
  expect(register.read(scope).records.map((r) => r.occurredAt)).toEqual([at('0002'), at('0004')]);
});

it('refuses to record deliveries with an unverifiable publication time', () => {
  const { register, email } = createRegister('not a date');
  expect(() => register.record(delivery(email, at('000')), null)).toThrow('actual time');
  expect(db.prepare('SELECT COUNT(*) AS n FROM result_notice_records').get()).toEqual({ n: 0 });
});

it('normalizes second precision and millisecond aliases without changing a retry', () => {
  const { register, email, time, scope } = createRegister();
  const first = delivery(email, '2026-09-01T10:00:00Z');
  expect(() => register.record({ ...first, occurredAt: '2026-09-01T10:00Z' }, null)).toThrow('actual time');
  register.record(first, null);
  register.record({ ...first, occurredAt: at('0000000') }, null);
  expect(register.read(scope).records.map((r) => r.occurredAt)).toEqual([time]);
});

it.each([new Date(NaN), new Date(8640000000000000)])(
  'rejects invalid recorder clock %# before appending a record',
  (now) => {
    const { register, email } = createRegister(undefined, now);
    expect(() => register.record(delivery(email, at('001')), null)).toThrow('actual time');
    expect(db.prepare('SELECT COUNT(*) AS n FROM result_notice_records').get()).toEqual({ n: 0 });
  },
);
