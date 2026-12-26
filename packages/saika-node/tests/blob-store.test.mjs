// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { BlobStore } from '../src/records/evidence/blob-store.mjs';
import { problem } from '../src/wire.mjs';

import { workDirectory } from './support/work-dir.mjs';

const workspace = randomUUID();
const owner = randomUUID();
const meet = randomUUID();
const received = Date.parse('2026-01-02T03:04:05Z');
const expiresAt = new Date(received + 3_600_000).toISOString();

function upload(text) {
  return {
    uploadId: randomUUID(),
    expectedDigest: `sha256:${createHash('sha256').update(text).digest('hex')}`,
    expectedSize: String(Buffer.byteLength(text)),
    mediaType: 'application/octet-stream',
    scope: { meetId: meet, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
  };
}

function openStore(path, { clock = () => received, quotaBytes, ownerQuotaBytes, readOnly = false } = {}) {
  const db = new DatabaseSync(path, { readOnly });
  db.exec('PRAGMA foreign_keys=ON');
  if (!readOnly) migrateLedger(db);
  return { db, store: new BlobStore(db, { clock, quotaBytes, ownerQuotaBytes, readOnly }) };
}

function memoryStore(t) {
  const opened = openStore(':memory:');
  t.after(() => opened.db.close());
  return opened;
}

function diskFixture(t) {
  const dir = workDirectory('blobs');
  const databases = [];
  t.after(() => {
    for (const db of databases) if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return (options) => {
    const opened = openStore(join(dir, 'evidence.sqlite3'), options);
    databases.push(opened.db);
    return opened;
  };
}

test('resumes after restart, retries identical bytes, then exposes only the verified original', (t) => {
  const open = diskFixture(t);
  const { db, store } = open();
  const payload = upload('abcdef');
  const { uploadId, expectedDigest } = payload;
  const initial = store.begin(workspace, owner, payload, expiresAt);
  assert.deepEqual(initial, {
    uploadId,
    expectedDigest,
    expectedSize: '6',
    acceptedOffset: '0',
    state: 'OPEN',
    maximumChunkBytes: 1048576,
    expiresAt,
    contentPath: `/api/v3/blob-uploads/${uploadId}/content`,
  });
  assert.throws(() => store.content(workspace, owner, expectedDigest), { status: 404 });
  assert.throws(() => store.complete(workspace, owner, payload), { code: 'UPLOAD_INCOMPLETE' });
  assert.equal(store.put(workspace, owner, uploadId, 0, 6, Buffer.from('abc')).acceptedOffset, '3');
  db.close();
  const resumed = open().store;
  assert.equal(resumed.get(workspace, owner, uploadId).acceptedOffset, '3');
  assert.equal(resumed.put(workspace, owner, uploadId, 0, 6, Buffer.from('abc')).acceptedOffset, '3');
  assert.throws(() => resumed.put(workspace, owner, uploadId, 2, 6, Buffer.from('cd')), {
    code: 'UPLOAD_OFFSET_MISMATCH',
  });
  assert.throws(() => resumed.put(workspace, owner, uploadId, 4, 6, Buffer.from('ef')), {
    code: 'UPLOAD_OFFSET_MISMATCH',
  });
  assert.equal(resumed.put(workspace, owner, uploadId, 3, 6, Buffer.from('def')).acceptedOffset, '6');
  assert.throws(() => resumed.content(workspace, owner, expectedDigest), { status: 404 });
  assert.equal(resumed.complete(workspace, owner, payload).state, 'VERIFIED');
  assert.equal(resumed.complete(workspace, owner, payload).state, 'VERIFIED');
  assert.throws(() => resumed.put(workspace, owner, uploadId, 3, 6, Buffer.from('xyz')), { code: 'CHUNK_CONFLICT' });
  const readOnly = open({ readOnly: true }).store;
  assert.equal(readOnly.get(workspace, owner, uploadId).state, 'VERIFIED');
  const { size, chunks } = readOnly.content(workspace, owner, expectedDigest);
  assert.equal(size, 6);
  assert.equal(Buffer.concat([...chunks]).toString(), 'abcdef');
  assert.throws(() => readOnly.begin(workspace, owner, upload('z'), expiresAt), { code: 'READ_ONLY_MODE' });
});

test('a paused evidence download lets a second connection checkpoint new filings and still returns the same original', (t) => {
  const open = diskFixture(t),
    writer = open();
  writer.db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; PRAGMA busy_timeout=0');
  const bytes = Buffer.from('first part, then the rest of the original');
  const doc = upload(bytes);
  writer.store.begin(workspace, owner, doc, expiresAt);
  writer.store.put(workspace, owner, doc.uploadId, 0, bytes.length, bytes.subarray(0, 10));
  writer.store.put(workspace, owner, doc.uploadId, 10, bytes.length, bytes.subarray(10));
  writer.store.complete(workspace, owner, doc);
  const reader = open({ readOnly: true }).store;
  const stream = reader.content(workspace, owner, doc.expectedDigest).chunks;
  try {
    const first = stream.next();
    assert.deepEqual(Buffer.from(first.value), bytes.subarray(0, 10));
    const next = upload('a new receipt document');
    writer.store.begin(workspace, owner, next, expiresAt);
    assert.equal(writer.store.get(workspace, owner, next.uploadId).state, 'OPEN');
    const checkpoint = writer.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    assert.deepEqual({ ...checkpoint }, { busy: 0, log: 0, checkpointed: 0 });
    assert.deepEqual(Buffer.concat([first.value, ...stream]), bytes);
    writer.db
      .prepare('DELETE FROM blob_chunks WHERE workspace=? AND upload_id=? AND start_byte=10')
      .run(workspace, doc.uploadId);
    assert.throws(() => [...reader.content(workspace, owner, doc.expectedDigest).chunks], { code: 'STORAGE_FAULT' });
  } finally {
    stream.return();
  }
});

test('reports a storage fault on a full or read-only ledger and resumes from the committed offset', (t) => {
  const open = diskFixture(t);
  const { db, store } = open();
  const bytes = Buffer.alloc(65536, 65);
  const payload = upload(bytes);
  const { uploadId, expectedDigest } = payload;
  store.begin(workspace, owner, payload, expiresAt);
  store.put(workspace, owner, uploadId, 0, bytes.length, bytes.subarray(0, 8));
  const { page_count: pages } = db.prepare('PRAGMA page_count').get();
  for (const [pragma, expectedCode] of [
    ['PRAGMA query_only=ON', 8],
    ['PRAGMA query_only=OFF; PRAGMA max_page_count=' + pages, 13],
  ]) {
    db.exec(pragma);
    assert.throws(
      () => store.put(workspace, owner, uploadId, 8, bytes.length, bytes.subarray(8)),
      (error) => {
        assert.equal(error.errcode, expectedCode);
        const failure = problem(error);
        assert.equal(failure.status, 503);
        assert.equal(failure.body.code, 'STORAGE_FAULT');
        assert.equal(failure.body.retryable, true);
        return true;
      },
    );
    assert.equal(store.get(workspace, owner, uploadId).acceptedOffset, '8');
    assert.throws(() => store.content(workspace, owner, expectedDigest), { code: 'NOT_FOUND' });
  }
  db.close();
  const resumed = open().store;
  assert.equal(resumed.get(workspace, owner, uploadId).acceptedOffset, '8');
  resumed.put(workspace, owner, uploadId, 8, bytes.length, bytes.subarray(8));
  assert.equal(resumed.complete(workspace, owner, payload).state, 'VERIFIED');
  assert.deepEqual(Buffer.concat([...resumed.content(workspace, owner, expectedDigest).chunks]), bytes);
});

test('quarantines same-range conflicts and content digest mismatches, including inside a command transaction', (t) => {
  const { db, store } = memoryStore(t);
  const payload = upload('abcdef');
  store.begin(workspace, owner, payload, expiresAt);
  store.put(workspace, owner, payload.uploadId, 0, 6, Buffer.from('abc'));
  assert.throws(() => store.put(workspace, owner, payload.uploadId, 0, 6, Buffer.from('123')), {
    status: 409,
    code: 'CHUNK_CONFLICT',
    commitState: true,
  });
  assert.equal(store.get(workspace, owner, payload.uploadId).state, 'FAILED');
  assert.throws(() => store.put(workspace, owner, payload.uploadId, 3, 6, Buffer.from('def')), {
    code: 'UPLOAD_QUARANTINED',
  });

  const second = upload('x');
  store.begin(workspace, owner, second, expiresAt);
  store.put(workspace, owner, second.uploadId, 0, 1, Buffer.from('y'));
  const claimed = { workspace, owner, uploadId: second.uploadId, size: 1, digest: second.expectedDigest };
  assert.throws(() => store.complete(workspace, owner, second, claimed), { code: 'UPLOAD_CHANGED_RETRY' });
  const measured = store.measure(workspace, owner, second);
  db.exec('BEGIN IMMEDIATE');
  assert.throws(() => store.complete(workspace, owner, second, measured), {
    code: 'BLOB_DIGEST_MISMATCH',
    commitState: true,
  });
  assert.equal(db.isTransaction, true);
  db.exec('COMMIT');
  assert.equal(store.get(workspace, owner, second.uploadId).state, 'FAILED');
  assert.throws(() => store.content(workspace, owner, second.expectedDigest), { status: 404 });
});

test('limits sizes, tracks reservations across connections, and frees expired staging bytes', (t) => {
  let now = received;
  const open = diskFixture(t);
  const { store } = open({ quotaBytes: 4, clock: () => now });
  const second = open({ quotaBytes: 4, clock: () => now }).store;
  const payload = upload('abcd');
  assert.throws(() => store.begin(workspace, owner, { ...payload, expectedSize: '9223372036854775807' }, expiresAt), {
    status: 413,
  });
  store.begin(workspace, owner, payload, expiresAt);
  assert.throws(() => second.begin(workspace, owner, upload('x'), expiresAt), { code: 'BLOB_QUOTA_EXCEEDED' });
  assert.throws(() => store.put(workspace, owner, payload.uploadId, 0, 3, Buffer.from('x')), {
    code: 'UPLOAD_SIZE_MISMATCH',
  });
  assert.throws(() => store.put(workspace, owner, payload.uploadId, 0, 4, new Uint8Array(1048577)), { status: 413 });
  assert.throws(() => store.put(workspace, owner, payload.uploadId, 4, 4, Buffer.from('x')), { status: 400 });
  store.put(workspace, owner, payload.uploadId, 0, 4, Buffer.from('abcd'));
  now = Date.parse(expiresAt);
  assert.equal(store.get(workspace, owner, payload.uploadId).state, 'CANCELLED');
  assert.throws(() => store.complete(workspace, owner, payload), { status: 410 });
  const nextExpiry = new Date(now + 10000).toISOString();
  second.begin(workspace, owner, upload('abcd'), nextExpiry);
  assert.equal(store.get(workspace, owner, payload.uploadId).acceptedOffset, '0');
});

test('honours each submitting identity’s storage allowance as well as the shared allowance after restart', (t) => {
  const open = diskFixture(t);
  const limits = { quotaBytes: 10, ownerQuotaBytes: 6 };
  const first = open(limits);
  const original = upload('abcdef');
  first.store.begin(workspace, owner, original, expiresAt);
  first.store.put(workspace, owner, original.uploadId, 0, 6, Buffer.from('abcdef'));
  first.store.complete(workspace, owner, original);
  first.db.close();

  const { store } = open(limits);
  assert.throws(() => store.begin(workspace, owner, upload('g'), expiresAt), { code: 'BLOB_OWNER_QUOTA_EXCEEDED' });
  const peer = randomUUID();
  const remainder = upload('wxyz');
  store.begin(workspace, peer, remainder, expiresAt);
  assert.throws(() => store.begin(workspace, peer, upload('!'), expiresAt), { code: 'BLOB_QUOTA_EXCEEDED' });
  store.put(workspace, peer, remainder.uploadId, 0, 4, Buffer.from('wxyz'));
  store.complete(workspace, peer, remainder);
  assert.deepEqual(
    Buffer.concat([...store.content(workspace, owner, original.expectedDigest).chunks]),
    Buffer.from('abcdef'),
  );
  assert.deepEqual(
    Buffer.concat([...store.content(workspace, peer, remainder.expectedDigest).chunks]),
    Buffer.from('wxyz'),
  );
});

test('scopes discovery, sessions, updates and content to the workspace and owner', (t) => {
  const { store } = memoryStore(t);
  const first = upload('');
  const second = upload('b');
  for (const payload of [first, second]) store.begin(workspace, owner, payload, expiresAt);
  store.complete(workspace, owner, first);
  const sorted = [first.uploadId, second.uploadId].sort();
  assert.deepEqual(store.list(workspace, owner, null, 1), sorted.slice(0, 1));
  assert.deepEqual(store.list(workspace, owner, sorted[0], 10), sorted.slice(1));
  for (const [otherWorkspace, otherOwner] of [
    [randomUUID(), owner],
    [workspace, randomUUID()],
  ]) {
    assert.deepEqual(store.list(otherWorkspace, otherOwner, null, 10), []);
    assert.throws(() => store.get(otherWorkspace, otherOwner, first.uploadId), { status: 404 });
    assert.throws(() => store.content(otherWorkspace, otherOwner, first.expectedDigest), { status: 404 });
    assert.throws(() => store.complete(otherWorkspace, otherOwner, first), { status: 404 });
    assert.throws(() => store.put(otherWorkspace, otherOwner, second.uploadId, 0, 1, Buffer.from('b')), {
      status: 404,
    });
  }
  const content = store.content(workspace, owner, first.expectedDigest);
  assert.equal(content.size, 0);
  assert.deepEqual([...content.chunks], []);
});

test('shares the command transaction so rollback leaves no upload or verification', (t) => {
  const { db, store } = memoryStore(t);
  const payload = upload('x');
  db.exec('BEGIN IMMEDIATE');
  store.begin(workspace, owner, payload, expiresAt);
  db.exec('ROLLBACK');
  assert.throws(() => store.get(workspace, owner, payload.uploadId), { status: 404 });
  store.begin(workspace, owner, payload, expiresAt);
  store.put(workspace, owner, payload.uploadId, 0, 1, Buffer.from('x'));
  const measured = store.measure(workspace, owner, payload);
  db.exec('BEGIN IMMEDIATE');
  store.complete(workspace, owner, payload, measured);
  db.exec('ROLLBACK');
  assert.equal(store.get(workspace, owner, payload.uploadId).state, 'OPEN');
  assert.throws(() => store.content(workspace, owner, payload.expectedDigest), { status: 404 });
});
test('case evidence requires a verified original covering the case, even when the same owner has identical bytes in other event or cell scopes', (t) => {
  const { store } = memoryStore(t),
    bytes = Buffer.from('Scoped evidence');
  const base = upload(bytes),
    event = randomUUID(),
    cell = randomUUID(),
    other = randomUUID();
  const scope = { ...base.scope, coverage: 'EVENTS', eventIds: [event], cellIds: [cell] };
  function add(where) {
    const doc = { ...base, uploadId: randomUUID(), scope: where };
    store.begin(workspace, owner, doc, expiresAt);
    store.put(workspace, owner, doc.uploadId, 0, bytes.length, bytes);
    store.complete(workspace, owner, doc);
  }
  add({ ...scope, eventIds: [other] });
  add({ ...scope, cellIds: [other] });
  assert.throws(() => store.content(workspace, owner, base.expectedDigest, scope), { status: 404 });
  assert.throws(() => store.content(workspace, owner, base.expectedDigest, base.scope), { status: 404 });
  add(scope);
  assert.deepEqual(Buffer.concat([...store.content(workspace, owner, base.expectedDigest, scope).chunks]), bytes);
  assert.throws(() => store.content(workspace, owner, base.expectedDigest, base.scope), { status: 404 });
  add(base.scope);
  assert.equal(store.content(workspace, owner, base.expectedDigest, scope).size, bytes.length);
});
