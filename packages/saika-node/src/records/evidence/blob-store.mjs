// SPDX-License-Identifier: MIT
// @ts-check
import { createHash } from 'node:crypto';

import { writeTransaction } from '../../ledger/ledger-transaction.mjs';
import { containsScope } from '../../procedure-validation.mjs';

import { EvidenceHolds } from './evidence-holds.mjs';

const maximumChunkBytes = 1024 * 1024;
const maximumBlobBytes = 512 * maximumChunkBytes;

/**
 * Returns a check whether an owner filed a verified original with the digest and media type.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {(workspace: string, owner: string, digest: string, mediaType: string) => boolean}
 */
export function verifiedOriginals(db) {
  const typed = db.prepare(
    "SELECT 1 FROM blob_uploads WHERE workspace=? AND owner=? AND expected_digest=? AND media_type=? AND state='VERIFIED' LIMIT 1",
  );
  return (workspace, owner, digest, mediaType) => Boolean(typed.get(workspace, owner, digest, mediaType));
}

function failure(status, code, commitState = false) {
  return Object.assign(new Error(code), { status, code, commitState });
}

// The wire schema validates the counter as a string. Convert only after checking the storage limit.
function storageSize(counter) {
  if (typeof counter !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(counter)) throw failure(422, 'INVALID_SIZE');
  if (BigInt(counter) > BigInt(maximumBlobBytes)) throw failure(413, 'BLOB_TOO_LARGE');
  return Number(counter);
}

function expiredUpload(row, now) {
  return row.state === 'OPEN' && row.expires_ms <= now;
}

function session(row, now, retained = false) {
  const expired = expiredUpload(row, now);
  return {
    uploadId: row.upload_id,
    expectedDigest: row.expected_digest,
    expectedSize: String(row.expected_size),
    acceptedOffset: String(expired && !retained ? 0 : row.accepted_offset),
    ...(retained ? { retainedByHold: true } : {}),
    maximumChunkBytes,
    state: expired ? 'CANCELLED' : row.state,
    expiresAt: row.expires_at,
    contentPath: `/api/v3/blob-uploads/${row.upload_id}/content`,
  };
}

export class BlobStore {
  #measurements = new WeakSet();

  constructor(
    db,
    { quotaBytes = 1024 * maximumChunkBytes, ownerQuotaBytes = quotaBytes, clock = Date.now, readOnly = false } = {},
  ) {
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes < 0) throw new Error('Invalid blob quota');
    if (!Number.isSafeInteger(ownerQuotaBytes) || ownerQuotaBytes < 0 || ownerQuotaBytes > quotaBytes)
      throw new Error('Invalid blob owner quota');
    this.db = db;
    this.quotaBytes = quotaBytes;
    this.ownerQuotaBytes = ownerQuotaBytes;
    this.clock = clock;
    this.readOnly = readOnly;
    this.holds = new EvidenceHolds(db, readOnly);
    if (readOnly) return;
    db.exec(`
      CREATE TABLE IF NOT EXISTS blob_uploads (
        workspace TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        scope TEXT NOT NULL,
        media_type TEXT NOT NULL,
        expected_digest TEXT NOT NULL,
        expected_size INTEGER NOT NULL CHECK(expected_size BETWEEN 0 AND 536870912),
        accepted_offset INTEGER NOT NULL DEFAULT 0 CHECK(accepted_offset BETWEEN 0 AND expected_size),
        expires_at TEXT NOT NULL,
        expires_ms INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'OPEN' CHECK(state IN ('OPEN','VERIFIED','FAILED','CANCELLED')),
        PRIMARY KEY(workspace, upload_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS blob_owner ON blob_uploads(workspace, owner, upload_id);
      CREATE INDEX IF NOT EXISTS verified_blob_digest ON blob_uploads(workspace, owner, expected_digest)
        WHERE state = 'VERIFIED';
      CREATE INDEX IF NOT EXISTS expiring_blob ON blob_uploads(expires_ms) WHERE state = 'OPEN';
      CREATE TABLE IF NOT EXISTS blob_chunks (
        workspace TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        start_byte INTEGER NOT NULL CHECK(start_byte >= 0),
        bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 1048576),
        PRIMARY KEY(workspace, upload_id, start_byte),
        FOREIGN KEY(workspace, upload_id) REFERENCES blob_uploads(workspace, upload_id)
      ) STRICT;
    `);
  }

  #write(operation) {
    if (this.readOnly) throw failure(403, 'READ_ONLY_MODE');
    return writeTransaction(this.db, operation);
  }

  #owned(workspace, owner, id) {
    const row = this.db
      .prepare('SELECT * FROM blob_uploads WHERE workspace=? AND owner=? AND upload_id=?')
      .get(workspace, owner, id);
    if (!row) throw failure(404, 'NOT_FOUND');
    return row;
  }

  #writable(row) {
    if (row.state === 'CANCELLED' || expiredUpload(row, this.clock())) throw failure(410, 'UPLOAD_EXPIRED');
    if (row.state === 'FAILED') throw failure(409, 'UPLOAD_QUARANTINED');
  }

  #quarantine(row, code) {
    this.db
      .prepare("UPDATE blob_uploads SET state='FAILED' WHERE workspace=? AND upload_id=? AND state='OPEN'")
      .run(row.workspace, row.upload_id);
    throw failure(409, code, true);
  }

  begin(workspace, owner, payload, expiresAt) {
    const size = storageSize(payload.expectedSize);
    const expiresMs = Date.parse(expiresAt);
    const now = this.clock();
    if (!Number.isFinite(expiresMs) || expiresMs <= now) throw failure(410, 'UPLOAD_EXPIRED');
    return this.#write(() => {
      const expired = `state='OPEN' AND expires_ms <= ? AND NOT EXISTS (
        SELECT 1 FROM active_evidence_hold_items h WHERE h.workspace=blob_uploads.workspace AND h.upload_id=blob_uploads.upload_id)`;
      this.db
        .prepare(
          `DELETE FROM blob_chunks WHERE (workspace,upload_id) IN
        (SELECT workspace,upload_id FROM blob_uploads WHERE ${expired})`,
        )
        .run(now);
      this.db.prepare(`UPDATE blob_uploads SET state='CANCELLED', accepted_offset=0 WHERE ${expired}`).run(now);
      const existing = this.db
        .prepare('SELECT owner FROM blob_uploads WHERE workspace=? AND upload_id=?')
        .get(workspace, payload.uploadId);
      if (existing) throw existing.owner === owner ? failure(409, 'UPLOAD_ID_CONFLICT') : failure(404, 'NOT_FOUND');
      const { used, ownerUsed } = this.db
        .prepare(
          `SELECT COALESCE(SUM(bytes), 0) AS used,
            COALESCE(SUM(bytes) FILTER (WHERE workspace=? AND owner=?), 0) AS ownerUsed
           FROM (SELECT workspace, owner,
             CASE WHEN state='OPEN' AND expires_ms > ? THEN expected_size ELSE accepted_offset END AS bytes
             FROM blob_uploads)`,
        )
        .get(workspace, owner, now);
      if (size > this.quotaBytes - used) throw failure(413, 'BLOB_QUOTA_EXCEEDED');
      if (size > this.ownerQuotaBytes - ownerUsed) throw failure(413, 'BLOB_OWNER_QUOTA_EXCEEDED');
      this.db
        .prepare(
          `INSERT INTO blob_uploads
        (workspace, upload_id, owner, scope, media_type, expected_digest, expected_size, expires_at, expires_ms)
        VALUES (?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          workspace,
          payload.uploadId,
          owner,
          JSON.stringify(payload.scope),
          payload.mediaType,
          payload.expectedDigest,
          size,
          expiresAt,
          expiresMs,
        );
      return this.get(workspace, owner, payload.uploadId);
    });
  }

  get(workspace, owner, id) {
    const row = this.#owned(workspace, owner, id);
    const now = this.clock();
    return session(row, now, expiredUpload(row, now) && this.holds.retains(workspace, id));
  }

  list(workspace, owner, afterId, limit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw failure(400, 'INVALID_LIMIT');
    return this.db
      .prepare(
        `SELECT upload_id FROM blob_uploads
      WHERE workspace=? AND owner=? AND upload_id>? ORDER BY upload_id LIMIT ?`,
      )
      .all(workspace, owner, afterId ?? '', limit)
      .map((row) => row.upload_id);
  }

  put(workspace, owner, id, start, total, bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw failure(400, 'EMPTY_CHUNK');
    if (bytes.byteLength > maximumChunkBytes) throw failure(413, 'CHUNK_TOO_LARGE');
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(total) ||
      total < bytes.byteLength ||
      start > total - bytes.byteLength
    ) {
      throw failure(400, 'INVALID_CONTENT_RANGE');
    }
    return this.#write(() => {
      const row = this.#owned(workspace, owner, id);
      this.#writable(row);
      if (row.expected_size !== total) throw failure(409, 'UPLOAD_SIZE_MISMATCH');
      if (start < row.accepted_offset) {
        const previous = this.db
          .prepare('SELECT bytes FROM blob_chunks WHERE workspace=? AND upload_id=? AND start_byte=?')
          .get(workspace, id, start);
        if (!previous || previous.bytes.byteLength !== bytes.byteLength) throw failure(409, 'UPLOAD_OFFSET_MISMATCH');
        if (!Buffer.from(previous.bytes).equals(bytes)) {
          if (row.state === 'VERIFIED') throw failure(409, 'CHUNK_CONFLICT');
          this.#quarantine(row, 'CHUNK_CONFLICT');
        }
        return session(row, this.clock());
      }
      if (start !== row.accepted_offset || row.state === 'VERIFIED') throw failure(409, 'UPLOAD_OFFSET_MISMATCH');
      this.db
        .prepare('INSERT INTO blob_chunks (workspace, upload_id, start_byte, bytes) VALUES (?,?,?,?)')
        .run(workspace, id, start, bytes);
      this.db
        .prepare('UPDATE blob_uploads SET accepted_offset=? WHERE workspace=? AND upload_id=?')
        .run(start + bytes.byteLength, workspace, id);
      return this.get(workspace, owner, id);
    });
  }

  *#download(workspace, id, size) {
    // Verified ranges are immutable. Finish each SQLite read before handing bytes to a slow client.
    const query = this.db.prepare('SELECT bytes FROM blob_chunks WHERE workspace=? AND upload_id=? AND start_byte=?');
    let offset = 0;
    while (offset < size) {
      const row = query.get(workspace, id, offset);
      if (!row || !row.bytes.length || row.bytes.length > size - offset) throw failure(503, 'STORAGE_FAULT');
      offset += row.bytes.length;
      yield row.bytes;
    }
  }

  // Once the advertised length has arrived, the byte ranges are immutable. Hash them before taking the
  // command writer lock, then recheck owner, state and metadata in the short commit transaction.
  measure(workspace, owner, { uploadId, expectedDigest, expectedSize }) {
    const row = this.db
      .prepare(
        `SELECT expected_size FROM blob_uploads WHERE workspace=? AND owner=? AND upload_id=?
      AND state='OPEN' AND expires_ms>? AND accepted_offset=expected_size AND expected_digest=? AND expected_size=?`,
      )
      .get(workspace, owner, uploadId, this.clock(), expectedDigest, expectedSize);
    if (!row) return undefined;
    const hash = createHash('sha256');
    let size = 0;
    const chunks = this.db.prepare(
      'SELECT bytes FROM blob_chunks WHERE workspace=? AND upload_id=? ORDER BY start_byte',
    );
    for (const { bytes } of chunks.iterate(workspace, uploadId)) {
      hash.update(bytes);
      size += bytes.byteLength;
    }
    const measurement = Object.freeze({ workspace, owner, uploadId, size, digest: `sha256:${hash.digest('hex')}` });
    this.#measurements.add(measurement);
    return measurement;
  }

  complete(workspace, owner, payload, measurement = this.measure(workspace, owner, payload)) {
    const { uploadId, expectedDigest, expectedSize } = payload;
    return this.#write(() => {
      const row = this.#owned(workspace, owner, uploadId);
      this.#writable(row);
      if (row.expected_digest !== expectedDigest || String(row.expected_size) !== expectedSize)
        throw failure(409, 'UPLOAD_METADATA_MISMATCH');
      if (row.state === 'VERIFIED') return session(row, this.clock());
      if (row.accepted_offset !== row.expected_size) throw failure(409, 'UPLOAD_INCOMPLETE');
      if (
        !this.#measurements.has(measurement) ||
        measurement.workspace !== workspace ||
        measurement.owner !== owner ||
        measurement.uploadId !== uploadId
      ) {
        throw failure(409, 'UPLOAD_CHANGED_RETRY');
      }
      if (measurement.size !== row.expected_size || measurement.digest !== expectedDigest)
        this.#quarantine(row, 'BLOB_DIGEST_MISMATCH');
      this.db
        .prepare("UPDATE blob_uploads SET state='VERIFIED' WHERE workspace=? AND upload_id=?")
        .run(workspace, uploadId);
      return this.get(workspace, owner, uploadId);
    });
  }

  receivedPrefix(principal, holdId, uploadId) {
    const hold = this.holds.get(principal, holdId);
    if (hold.state !== 'ACTIVE' || !hold.evidenceIds.includes(uploadId)) throw failure(404, 'NOT_FOUND');
    const row = this.db
      .prepare(
        'SELECT state,expires_ms,accepted_offset,expected_size,expected_digest FROM blob_uploads WHERE workspace=? AND upload_id=?',
      )
      .get(principal.workspaceId, uploadId);
    if (!row || row.state === 'CANCELLED') throw failure(409, 'HELD_BYTES_UNAVAILABLE');
    return {
      state: expiredUpload(row, this.clock()) ? 'CANCELLED' : row.state,
      expectedDigest: row.expected_digest,
      size: row.accepted_offset,
      expectedSize: row.expected_size,
      chunks: this.#download(principal.workspaceId, uploadId, row.accepted_offset),
    };
  }

  content(workspace, owner, digest, requiredScope, mediaType) {
    const rows = this.db
      .prepare(
        `SELECT upload_id, expected_size, scope FROM blob_uploads
      WHERE workspace=? AND owner=? AND expected_digest=? AND state='VERIFIED' AND (? IS NULL OR media_type=?)`,
      )
      .iterate(workspace, owner, digest, mediaType ?? null, mediaType ?? null);
    for (const row of rows) {
      if (!requiredScope || containsScope(JSON.parse(row.scope), requiredScope)) {
        return { size: row.expected_size, chunks: this.#download(workspace, row.upload_id, row.expected_size) };
      }
    }
    throw failure(404, 'NOT_FOUND');
  }
}
