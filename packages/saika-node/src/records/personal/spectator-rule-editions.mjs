// SPDX-License-Identifier: MIT
// @ts-check
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';

const sha = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const registered = (db) => hasTable(db, 'spectator_adopted_edition');

function readPeriod(bytes, stageId) {
  try {
    const pack = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const stages = pack.capabilities.courseOfFire.stages.filter((stage) => stage.id === stageId);
    if (
      pack.schemaVersion !== 1 ||
      stages.length !== 1 ||
      stages[0].timer?.mode !== 'stage' ||
      ![pack.id, pack.eventCode, pack.authority.organization, pack.authority.edition, stageId].every(
        (s) => typeof s === 'string' && s.trim(),
      )
    )
      throw new Error();
    const durationSeconds = stages[0].timer.durationSeconds;
    if (!Number.isSafeInteger(durationSeconds) || durationSeconds <= 0) throw new Error();
    return {
      digest: sha(bytes),
      id: pack.id,
      eventCode: pack.eventCode,
      organization: pack.authority.organization,
      edition: pack.authority.edition,
      stageId,
      durationSeconds,
    };
  } catch {
    throw new ApiError(422, 'INVALID_SPECTATOR_RULE_PERIOD');
  }
}

export function openSpectatorEdition(db, settings, base) {
  const declaration = settings.rulePack;
  if (!declaration) {
    if (registered(db)) throw new Error('Restore the registered spectator rule edition.');
    return null;
  }
  validateRecord('Digest', declaration.digest);
  if (!registered(db) && db.prepare('SELECT 1 FROM spectator_clock_reports LIMIT 1').get())
    throw new Error('An in-progress or completed clock cannot adopt a rule edition retroactively.');
  db.exec(`CREATE TABLE IF NOT EXISTS spectator_adopted_edition (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), metadata TEXT NOT NULL, original BLOB NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS spectator_future_editions (
    digest TEXT PRIMARY KEY, metadata TEXT NOT NULL, original BLOB NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS spectator_edition_reviews (
    digest TEXT PRIMARY KEY REFERENCES spectator_future_editions(digest),review TEXT NOT NULL,report_digest TEXT NOT NULL,original BLOB NOT NULL
  ) STRICT`);
  let active = activeEdition(db);
  if (!active) {
    const bytes = readFileSync(resolve(base, declaration.file));
    active = readPeriod(bytes, declaration.stageId);
    if (active.digest !== declaration.digest || active.durationSeconds !== settings.durationSeconds)
      throw new Error('The rule edition differs from the timing registration.');
    db.prepare('INSERT INTO spectator_adopted_edition VALUES(1,?,?)').run(JSON.stringify(active), bytes);
  }
  if (
    active.digest !== declaration.digest ||
    active.stageId !== declaration.stageId ||
    active.durationSeconds !== settings.durationSeconds
  )
    throw new Error('The active spectator rule edition is fixed for this run.');
  return active;
}

export function activeEdition(db) {
  if (!registered(db)) return null;
  const row = db.prepare('SELECT metadata FROM spectator_adopted_edition WHERE singleton=1').get();
  return row && JSON.parse(row.metadata);
}

export function reviewEdition(db, active, statement, bytes, receiptDigest) {
  if (!active || statement.currentDigest !== active.digest) throw new ApiError(409, 'SPECTATOR_EDITION_SCOPE');
  validateRecord('Digest', statement.editionDigest);
  if (statement.kind === 'FILE_EDITION') {
    if (typeof statement.document !== 'string') throw new ApiError(422, 'INVALID_SPECTATOR_RULE_PERIOD');
    const original = Buffer.from(statement.document, 'base64');
    if (original.toString('base64') !== statement.document || sha(original) !== statement.editionDigest)
      throw new ApiError(422, 'SPECTATOR_EDITION_DIGEST');
    const candidate = readPeriod(original, active.stageId);
    if (
      candidate.eventCode !== active.eventCode ||
      candidate.organization !== active.organization ||
      candidate.digest === active.digest
    )
      throw new ApiError(409, 'SPECTATOR_EDITION_SCOPE');
    return !!db
      .prepare('INSERT INTO spectator_future_editions VALUES(?,?,?) ON CONFLICT(digest) DO NOTHING')
      .run(candidate.digest, JSON.stringify(candidate), original).changes;
  }
  const key = statement.editionDigest;
  if (
    !['APPROVED_FOR_NEXT', 'DECLINED'].includes(statement.disposition) ||
    typeof statement.reason !== 'string' ||
    !statement.reason.trim()
  )
    throw new ApiError(422, 'SPECTATOR_EDITION_DECISION_REQUIRED');
  if (!db.prepare('SELECT 1 FROM spectator_future_editions WHERE digest=?').get(key))
    throw new ApiError(409, 'SPECTATOR_EDITION_NOT_FILED');
  const prior = db.prepare('SELECT report_digest FROM spectator_edition_reviews WHERE digest=?').get(key);
  if (prior && prior.report_digest !== receiptDigest) throw new ApiError(409, 'SPECTATOR_EDITION_ALREADY_REVIEWED');
  if (prior) return false;
  db.prepare('INSERT INTO spectator_edition_reviews VALUES(?,?,?,?)').run(
    key,
    statement.disposition,
    receiptDigest,
    bytes,
  );
  return true;
}

export function spectatorEditions(db) {
  const active = activeEdition(db);
  if (!active) return { active: null, submitted: [] };
  const rows = db
    .prepare(
      `SELECT e.metadata, r.review,r.report_digest AS reviewDigest FROM spectator_future_editions e
    LEFT JOIN spectator_edition_reviews r USING(digest) ORDER BY e.rowid`,
    )
    .all();
  return {
    active,
    submitted: rows.map(({ metadata, review, reviewDigest }) => ({
      edition: JSON.parse(metadata),
      status: review ?? 'PENDING_REVIEW',
      reviewDigest,
    })),
  };
}

export function nextSpectatorEdition(db, requested) {
  const active = activeEdition(db);
  if (!active) {
    if (requested) throw new Error('This run has no registered rule edition.');
    return null;
  }
  let original, metadata, reviewDigest;
  if (requested) {
    validateRecord('Digest', requested);
    const row = db
      .prepare(
        `SELECT e.original,e.metadata,r.report_digest FROM spectator_future_editions e JOIN spectator_edition_reviews r USING(digest)
      WHERE e.digest=? AND r.review='APPROVED_FOR_NEXT'`,
      )
      .get(requested);
    if (!row) throw new Error('An official must approve the requested edition for the next meet.');
    ({ original, metadata, report_digest: reviewDigest } = row);
  } else {
    ({ original, metadata } = db
      .prepare('SELECT original,metadata FROM spectator_adopted_edition WHERE singleton=1')
      .get());
  }
  const edition = JSON.parse(metadata);
  if (sha(original) !== edition.digest)
    throw new Error('The stored spectator rule document differs from the adopted digest.');
  return { bytes: original, edition, reviewDigest };
}
