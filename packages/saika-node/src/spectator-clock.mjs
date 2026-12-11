// SPDX-License-Identifier: MIT
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { ApiError, validateRecord } from './wire.mjs';

import {
  activeEdition,
  nextSpectatorEdition,
  openSpectatorEdition,
  reviewEdition,
} from './spectator-rule-editions.mjs';

export const spectatorClockFormat = 'saika.spectator-clock.v1';

function verificationKey(base, file) {
  const key = createPublicKey(readFileSync(resolve(base, file)));
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The spectator clock requires Ed25519 public keys.');
  return key;
}

function fingerprint(key) {
  return createHash('sha256')
    .update(key.export({ format: 'der', type: 'spki' }))
    .digest('hex');
}

// The clock has one observed period. Its stable ID also identifies that period in subsequent meet records.
function registerPeriod(db, settings) {
  db.exec(`CREATE TABLE IF NOT EXISTS spectator_clock_period (
    single INTEGER PRIMARY KEY REFERENCES spectator_clock_registration(single),
    step TEXT UNIQUE, explicit_step INTEGER NOT NULL, predecessor TEXT CHECK(json_valid(predecessor))
  ) STRICT`);
  const explicit = settings.stepId !== undefined;
  const requested = explicit ? validateRecord('Id', settings.stepId) : null;
  let predecessor = null;
  if (settings.previous !== undefined) {
    const fields = {};
    for (const field of ['workspaceId', 'meetId', 'ownerNodeId', 'runId', 'stepId']) {
      fields[field] =
        field === 'stepId' && settings.previous.stepId === null ? null : validateRecord('Id', settings.previous[field]);
    }
    fields.finishDigest =
      settings.previous.finishDigest === null ? null : validateRecord('Digest', settings.previous.finishDigest);
    if (fields.finishDigest === null) fields.openingDigest = validateRecord('Digest', settings.previous.openingDigest);
    if (settings.previous.reviewDigest !== undefined)
      fields.reviewDigest = validateRecord('Digest', settings.previous.reviewDigest);
    predecessor = JSON.stringify(fields);
  }
  let period = db.prepare('SELECT step,explicit_step,predecessor FROM spectator_clock_period WHERE single=1').get();
  if (!period) {
    // Earlier ledgers recorded a run without identifying its period. Preserve that distinction.
    const historical = db.prepare('SELECT 1 FROM spectator_clock_reports LIMIT 1').get();
    if (historical && explicit) throw new Error('An existing timing report has no registered period ID.');
    period = { step: historical ? null : (requested ?? randomUUID()), explicit_step: Number(explicit), predecessor };
    db.prepare('INSERT INTO spectator_clock_period VALUES(1,?,?,?)').run(
      period.step,
      period.explicit_step,
      predecessor,
    );
  }
  if (
    (explicit && requested !== period.step) ||
    Number(explicit) !== period.explicit_step ||
    predecessor !== period.predecessor
  )
    throw new Error('Spectator period differs from its original registration.');
  return period.step;
}

export function readSpectatorRun(db) {
  const tables = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='spectator_clock_period'").get();
  if (!tables) throw new Error('Open the registered timing profile to record the period before reading its run.');
  const r = db
    .prepare(
      `SELECT c.*,p.step AS stepId,p.predecessor,f.digest AS finishDigest
    FROM spectator_clock_reading c JOIN spectator_clock_period p ON p.single=1
    LEFT JOIN spectator_clock_reports f ON f.kind='CONFIRMED_FINISH'`,
    )
    .get();
  if (!r) throw new Error('No spectator timing registration found.');
  const { predecessor, ...state } = r;
  const rulePack = activeEdition(db);
  return { ...state, previous: predecessor ? JSON.parse(predecessor) : null, ...(rulePack && { rulePack }) };
}

export function successorTiming(db, config, base, requestedEdition) {
  const source = readSpectatorRun(db);
  const selection = nextSpectatorEdition(db, requestedEdition);
  if (!(requestedEdition && source.startedAt) && (!source.finishedAt || !source.finishDigest))
    throw new Error('Select a completed simulated meet.');
  const settings = config.spectatorClock;
  const observer = verificationKey(base, settings.observerKeyFile);
  const official = verificationKey(base, settings.officialKeyFile);
  const pins = db.prepare('SELECT observer,official FROM spectator_clock_registration WHERE single=1').get();
  if (
    source.workspaceId !== config.workspaceId ||
    source.meetId !== config.meetId ||
    source.ownerNodeId !== config.nodeId ||
    source.runId !== settings.runId ||
    pins.observer !== fingerprint(observer) ||
    pins.official !== fingerprint(official)
  )
    throw new Error('The timing profile differs from the completed meet.');
  const { workspaceId, meetId, ownerNodeId, runId, stepId, finishDigest } = source;
  return {
    previous: {
      workspaceId,
      meetId,
      ownerNodeId,
      runId,
      stepId,
      finishDigest,
      ...(!finishDigest && {
        openingDigest: db.prepare("SELECT digest FROM spectator_clock_reports WHERE kind='OBSERVED_START'").get()
          .digest,
      }),
      ...(selection?.reviewDigest && { reviewDigest: selection.reviewDigest }),
    },
    selection,
    durationSeconds: selection?.edition.durationSeconds ?? source.durationSeconds,
    observer: observer.export({ type: 'spki', format: 'pem' }),
    official: official.export({ type: 'spki', format: 'pem' }),
  };
}

export function openSpectatorClock(db, config, base) {
  const registered = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='spectator_clock_registration'").get();
  const settings = config.spectatorClock;
  if (!settings) {
    if (registered) throw new Error('Restore the registered spectator clock configuration.');
    return null;
  }
  const run = validateRecord('Id', settings.runId);
  const duration = settings.durationSeconds;
  if (!Number.isSafeInteger(duration) || duration <= 0) throw new Error('Invalid spectator clock duration.');
  const observer = verificationKey(base, settings.observerKeyFile);
  const official = verificationKey(base, settings.officialKeyFile);
  const observerPin = fingerprint(observer),
    officialPin = fingerprint(official);
  if (observerPin === officialPin) throw new Error('Register distinct observer and official keys.');
  let period, edition;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS spectator_clock_registration (
      single INTEGER PRIMARY KEY CHECK(single=1), workspace TEXT NOT NULL, meet TEXT NOT NULL, owner TEXT NOT NULL,
      run TEXT NOT NULL, duration INTEGER NOT NULL, observer TEXT NOT NULL, official TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS spectator_clock_reports (
      kind TEXT PRIMARY KEY CHECK(kind IN ('OBSERVED_START','CONFIRMED_FINISH')), instant TEXT NOT NULL,
      digest TEXT UNIQUE NOT NULL, original BLOB NOT NULL
    ) STRICT;
    CREATE VIEW IF NOT EXISTS spectator_clock_reading AS SELECT r.run AS runId,r.workspace AS workspaceId,
      r.meet AS meetId,r.owner AS ownerNodeId,r.duration AS durationSeconds,o.instant AS startedAt,f.instant AS finishedAt
      FROM spectator_clock_registration r LEFT JOIN spectator_clock_reports o ON o.kind='OBSERVED_START'
      LEFT JOIN spectator_clock_reports f ON f.kind='CONFIRMED_FINISH' WHERE r.single=1;`);
    const pins = [config.workspaceId, config.meetId, config.nodeId, run, duration, observerPin, officialPin];
    db.prepare('INSERT INTO spectator_clock_registration VALUES(1,?,?,?,?,?,?,?) ON CONFLICT(single) DO NOTHING').run(
      ...pins,
    );
    const matches = db
      .prepare(
        'SELECT 1 FROM spectator_clock_registration WHERE workspace=? AND meet=? AND owner=? AND run=? AND duration=? AND observer=? AND official=?',
      )
      .get(...pins);
    if (!matches) throw new Error('Spectator clock identity differs from the original registration.');
    period = registerPeriod(db, settings);
    edition = openSpectatorEdition(db, settings, base);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  return (input, bytes, digest) => {
    const statement = input.statement;
    if (
      !statement ||
      typeof statement !== 'object' ||
      Array.isArray(statement) ||
      typeof input.signature !== 'string' ||
      !['OBSERVED_START', 'CONFIRMED_FINISH', 'FILE_EDITION', 'REVIEW_EDITION'].includes(statement.kind)
    )
      throw new ApiError(422, 'INVALID_CLOCK_REPORT');
    const finish = statement.kind === 'CONFIRMED_FINISH';
    if (
      statement.workspaceId !== config.workspaceId ||
      statement.meetId !== config.meetId ||
      statement.runId !== run ||
      ((statement.stepId !== undefined || settings.stepId !== undefined) && statement.stepId !== period) ||
      statement.ownerNodeId !== config.nodeId
    )
      throw new ApiError(409, 'CLOCK_SCOPE_MISMATCH');
    validateRecord('Timestamp', statement.occurredAt);
    // Keep the board and the ledger on the same whole-millisecond time scale.
    const instant = Date.parse(statement.occurredAt);
    if (
      !Number.isFinite(instant) ||
      new Date(instant).toISOString() !== statement.occurredAt ||
      !Number.isSafeInteger(instant + duration * 1000)
    )
      throw new ApiError(422, 'INVALID_CLOCK_INSTANT');
    const signature = Buffer.from(input.signature, 'base64');
    const data = canonicalizeWireJson(Buffer.from(JSON.stringify({ format: spectatorClockFormat, statement })));
    if (
      signature.length !== 64 ||
      signature.toString('base64') !== input.signature ||
      !verify(null, data, finish || statement.kind === 'REVIEW_EDITION' ? official : observer, signature)
    )
      throw new ApiError(403, 'CLOCK_SIGNATURE_REQUIRED');
    if (statement.kind === 'FILE_EDITION' || statement.kind === 'REVIEW_EDITION')
      return reviewEdition(db, edition, statement, bytes, digest);
    const existing = db.prepare('SELECT digest FROM spectator_clock_reports WHERE kind=?').get(statement.kind);
    if (existing) {
      if (existing.digest !== digest) throw new ApiError(409, 'CLOCK_REPORT_CONFLICT');
      return false;
    }
    if (finish) {
      const opening = db
        .prepare("SELECT instant,digest FROM spectator_clock_reports WHERE kind='OBSERVED_START'")
        .get();
      if (!opening || statement.openingDigest !== opening.digest || instant < Date.parse(opening.instant))
        throw new ApiError(409, 'CLOCK_OPENING_MISMATCH');
    } else if (statement.durationSeconds !== duration) throw new ApiError(409, 'CLOCK_DURATION_MISMATCH');
    db.prepare('INSERT INTO spectator_clock_reports VALUES(?,?,?,?)').run(
      statement.kind,
      statement.occurredAt,
      digest,
      bytes,
    );
    return true;
  };
}
