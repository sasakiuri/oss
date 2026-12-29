// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The personal profile, simulator originals, local receipts and the registered venue exchange.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as transportDigest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { checkLedgerFile, openLedgerReader } from '../../ledger/ledger-format.mjs';
import { localLedgerPath } from '../../ledger/ledger-location.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { createLedgerSection } from '../../ledger/schema.mjs';
import { authorityPayloadDigest } from '../../procedure-validation.mjs';
import { VenueStore } from '../../venue-sync/store.mjs';
import { readVenueConfig } from '../../venue-sync/venue-config.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';

import { claimFormat, sharedSimulatorSources } from './simulator-registry.mjs';
import {
  fileSourceChange,
  readSoloSources,
  resolveSampleBinding,
  sourceFormat,
  sourceKeys,
} from './solo-source-changes.mjs';
import { readSpectatorRun, spectatorClockFormat, successorTiming } from './spectator-clock.mjs';
import { spectatorEditions } from './spectator-rule-editions.mjs';

export const maxOriginal = 64 * 1024;
export const digestBytes = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

export function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160)
    throw new Error('Supply a name of 1–160 characters.');
  return value.trim();
}

export function readProfile(config) {
  if (config.profile !== 'solo' || config.device?.kind !== 'SIMULATOR')
    throw new Error('Expected a personal simulator profile.');
  const person = { personId: validateRecord('Id', config.person.personId), name: label(config.person.name) };
  const device = { kind: 'SIMULATOR', name: label(config.device.name) };
  for (const key of sourceKeys) device[key] = validateRecord('Id', config.device[key]);
  const segment = validateRecord('Segment', {
    segmentId: config.segmentId,
    attemptId: config.attemptId,
    bindingId: config.bindingId,
    sourceInstanceId: device.sourceInstanceId,
    sourceGeneration: device.sourceGeneration,
    streamId: device.streamId,
    firstSeq: '1',
    requirement: 'REQUIRED',
    closureBasisAllowed: ['CAPTURE_BOUNDARY'],
  });
  return {
    profileId: validateRecord('Id', config.profileId),
    ...(config.sharedSource && { enrollment: transportDigest(config.sharedSource) }),
    cellId: validateRecord('Id', config.cellId),
    person,
    device,
    segment,
  };
}

function parseOriginal(bytes) {
  /** @type {any} Each sample format is checked where it is read. */
  let sample;
  try {
    sample = parseWireJson(bytes);
  } catch {
    throw new ApiError(422, 'INVALID_SOLO_SAMPLE');
  }
  return sample;
}

function capture(profile, workspaceId, bytes, sample = parseOriginal(bytes)) {
  if (sample?.format !== sourceFormat || !Number.isSafeInteger(sample.value))
    throw new ApiError(422, 'INVALID_SOLO_SAMPLE');
  const { device, segment } = profile;
  if (sourceKeys.some((key) => device[key] !== sample[key])) throw new ApiError(409, 'SIMULATOR_BINDING_MISMATCH');
  const record = {
    schemaVersion: '3.0',
    workspaceId,
    originSourceId: device.sourceInstanceId,
    eventId: sample.eventId,
    streamId: device.streamId,
    captureSeq: sample.sequence,
    recordKind: 'MEASUREMENT',
    bindingSegmentId: segment.segmentId,
    capturedAt: sample.observedAt ?? null,
    sourceOrder: sample.sequence,
    payloadSchema: sourceFormat,
    data: { value: sample.value, sourceGeneration: device.sourceGeneration, originalDigest: digestBytes(bytes) },
  };
  try {
    return validateRecord('CaptureRecord', { ...record, eventDigest: authorityPayloadDigest(record) });
  } catch {
    throw new ApiError(422, 'INVALID_SOLO_SAMPLE');
  }
}

export function openCell(db, profile) {
  createLedgerSection(db, 'personal-cell');
  db.prepare('INSERT INTO solo_profile VALUES(1,?) ON CONFLICT(singleton) DO NOTHING').run(JSON.stringify(profile));
  if (
    authorityPayloadDigest(JSON.parse(db.prepare('SELECT identity FROM solo_profile').get().identity)) !==
    authorityPayloadDigest(profile)
  )
    throw new Error('Personal identity or simulator binding differs from the enrolled ledger.');
}

function saveOriginal(db, record, bytes, offset = 0n) {
  const digest = digestBytes(bytes);
  const seq = offset + BigInt(record.captureSeq);
  if (seq > 9223372036854775807n) throw new ApiError(422, 'INVALID_SOLO_SAMPLE');
  const event = record.eventId;
  const prior = db.prepare('SELECT event,digest FROM solo_capture WHERE seq=? OR event=?').all(seq, event);
  if (prior.length) {
    if (prior.length !== 1 || prior[0].digest !== digest || prior[0].event !== event)
      throw new ApiError(409, 'SIMULATOR_SEQUENCE_CONFLICT');
    return false;
  }
  db.prepare('INSERT INTO solo_capture VALUES(?,?,?,?,?)').run(seq, event, digest, bytes, JSON.stringify(record));
  return true;
}

function applyContiguousHistory(db, profile) {
  // An out-of-order original remains durable. Release only the contiguous prefix to this person's history.
  const next = db.prepare('SELECT CAST(COALESCE(MAX(seq),0) AS TEXT) AS seq FROM solo_history').get().seq;
  let cursor = BigInt(next) + 1n;
  const advance = db.prepare('INSERT INTO solo_history SELECT seq,?,?,? FROM solo_capture WHERE seq=?');
  while (
    cursor <= 9223372036854775807n &&
    advance.run(profile.person.personId, profile.segment.attemptId, profile.cellId, cursor).changes
  )
    cursor++;
}

export function receive(db, config, profile, id, bytes, venue, clock, claims, replacement) {
  const previous = db.prepare('SELECT digest FROM solo_deliveries WHERE id=?').get(id),
    digest = digestBytes(bytes);
  if (previous) {
    if (previous.digest !== digest) throw new ApiError(409, 'SOLO_DELIVERY_CONTENT_CHANGED');
    return;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    let code = 'SAVED',
      event = null;
    try {
      const sample = parseOriginal(bytes);
      if (replacement) {
        if (claims) throw new ApiError(409, 'SHARED_SIMULATOR_BINDING_FIXED');
        if (!fileSourceChange(db, config, profile, sample, bytes, digest)) code = 'DUPLICATE';
      } else if (claims && sample?.format === claimFormat) {
        claims.apply(id, sample);
      } else if (clock && sample?.format === spectatorClockFormat) {
        if (!clock(sample, bytes, digest)) code = 'DUPLICATE';
      } else {
        const binding = resolveSampleBinding(db, profile, sample);
        const allocation = claims?.owner(sample);
        if (allocation) binding.segment = allocation.segment;
        const record = capture(binding, config.workspaceId, bytes, sample);
        const owner = allocation ? { ...profile, cellId: allocation.ownerCellId } : profile;
        event = record.eventId;
        if (venue && !venue.sending) throw new ApiError(403, 'REGISTERED_CAPTURE_REQUIRED');
        const fresh = saveOriginal(db, record, bytes, binding.offset);
        if (fresh && venue) enqueueSimulator(venue, record, bytes);
        if (!venue) applyContiguousHistory(db, owner);
        if (!fresh) code = 'DUPLICATE';
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      code = error.code;
    }
    db.prepare('INSERT INTO solo_deliveries VALUES(?,?,?,?)').run(id, code, event, digest);
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function enqueueSimulator(venue, capture, bytes) {
  const packet = { type: 'SIMULATOR_ORIGINAL', capture, original: Buffer.from(bytes).toString('base64') };
  const self = venue.config.self;
  venue.insert(self, venue.highestStoredSeq(self) + 1n, packet, transportDigest(packet));
  venue.onEnqueue?.();
}

export function openSimulatorExchange(db, config, profile, base) {
  const existing = hasTable(db, 'simulator_exchange_identity');
  if (!config.simulatorExchange) {
    if (existing) throw new Error('Restore the registered simulator exchange configuration.');
    return null;
  }
  if (db.prepare('SELECT 1 FROM solo_source_changes LIMIT 1').get())
    throw new Error('A simulator exchange requires a fixed source enrollment.');
  const transport = readVenueConfig(resolve(base, config.simulatorExchange), config, true);
  const [peer] = transport.peers.values();
  if (transport.self.epoch !== config.ownerEpoch)
    throw new Error('Simulator transport epoch differs from this installation.');
  const identity = JSON.stringify([
    transport.self.id,
    transport.self.epoch,
    transport.self.keyFingerprint,
    peer.id,
    peer.epoch,
    peer.keyFingerprint,
    peer.send,
  ]);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!existing && hasTable(db, 'venue_identities'))
      throw new Error('Register simulator originals on a separate ledger.');
    createLedgerSection(db, 'simulator-exchange');
    db.prepare('INSERT INTO simulator_exchange_identity VALUES(1,?) ON CONFLICT(singleton) DO NOTHING').run(identity);
    if (db.prepare('SELECT identity FROM simulator_exchange_identity').get().identity !== identity)
      throw new Error('The saved source and destination differ from the simulator exchange.');
    if (!existing && peer.receive && db.prepare('SELECT 1 FROM solo_capture LIMIT 1').get())
      throw new Error('Use a fresh receiver ledger for remotely captured originals.');
    // A receiving ledger captures each original its source delivers, as if read from its own simulator.
    const receiveSimulatorOriginal = peer.send
      ? undefined
      : (packet) => {
          const bytes = Buffer.from(packet.original, 'base64');
          if (bytes.length > maxOriginal || bytes.toString('base64') !== packet.original)
            throw new Error('Invalid simulator original');
          const local = capture(profile, config.workspaceId, bytes);
          if (transportDigest(local) !== transportDigest(packet.capture)) throw new Error('CONTENT_CONFLICT');
          try {
            saveOriginal(db, local, bytes);
          } catch (error) {
            if (error.code === 'SIMULATOR_SEQUENCE_CONFLICT') throw new Error('CONTENT_CONFLICT', { cause: error });
            throw error;
          }
          applyContiguousHistory(db, profile);
        };
    const venue = new VenueStore(db, { config: transport, receiveSimulatorOriginal });
    if (venue.sending) {
      const missing = db.prepare(`SELECT c.record,c.original FROM solo_capture c WHERE NOT EXISTS
        (SELECT 1 FROM venue_events v WHERE v.sender=? AND v.epoch=? AND v.case_id=c.event) ORDER BY c.seq`);
      for (const row of missing.iterate(transport.self.id, transport.self.epoch))
        enqueueSimulator(venue, JSON.parse(row.record), row.original);
    }
    db.exec('COMMIT');
    return venue;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function inspect(config, base, after, receipt, action, requestedEdition) {
  const database = localLedgerPath(resolve(base, config.database));
  checkLedgerFile({ ...config, database, mode: 'REPLAY' });
  const db = openLedgerReader(database);
  try {
    db.exec('BEGIN');
    const profile = JSON.parse(
      /** @type {string} */ (db.prepare('SELECT identity FROM solo_profile WHERE singleton=1').get().identity),
    );
    if (authorityPayloadDigest(profile) !== authorityPayloadDigest(readProfile(config)))
      throw new Error('Personal profile differs from the ledger.');
    if (action === 'sources')
      return profile.enrollment ? sharedSimulatorSources(db, profile) : readSoloSources(db, profile);
    if (action === 'clock-run') return readSpectatorRun(db);
    if (action === 'clock-editions') return spectatorEditions(db);
    if (action === 'next-meet') return successorTiming(db, config, base, requestedEdition);
    if (receipt) {
      const saved = db.prepare('SELECT * FROM solo_deliveries WHERE id=?').get(validateRecord('Id', receipt));
      if (!saved) return { outcome: 'PENDING' };
      if (profile.enrollment) {
        const row = db.prepare('SELECT response FROM simulator_claim_receipts WHERE delivery=?').get(receipt);
        if (row) return { ...saved, response: JSON.parse(/** @type {string} */ (row.response)) };
      }
      return saved;
    }
    const rotated =
      hasTable(db, 'solo_source_changes') && db.prepare('SELECT 1 FROM solo_source_changes LIMIT 1').get();
    const position = rotated ? ',CAST(h.seq AS TEXT) AS position' : '';
    const rows = db
      .prepare(
        `SELECT h.person,h.attempt,h.cell,c.record${position} FROM solo_history h JOIN solo_capture c USING(seq)
      WHERE h.seq>CAST(? AS INTEGER) ORDER BY h.seq LIMIT 100`,
      )
      .all(validateRecord('Counter', after));
    const assignments = profile.enrollment ? sharedSimulatorSources(db, profile) : null;
    const latest = assignments?.at(-1);
    const current = latest && !latest.finalSeq ? latest : null;
    return {
      profile: assignments
        ? { ...profile, cellId: current?.cellId ?? null, segment: current?.segment ?? null }
        : profile,
      ...(assignments && { current, assignments }),
      history: rows.map((row) => ({ ...row, record: JSON.parse(/** @type {string} */ (row.record)) })),
    };
  } finally {
    db.close();
  }
}
