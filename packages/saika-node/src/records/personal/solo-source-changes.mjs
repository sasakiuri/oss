// SPDX-License-Identifier: MIT
// @ts-check
import { randomUUID } from 'node:crypto';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { ApiError, validateRecord } from '../../wire.mjs';
import { archiveRecoveryRequest } from '../archive/archive-sequence-ranges.mjs';

const sourceKeys = ['sourceInstanceId', 'sourceGeneration', 'streamId'];
const maxPosition = 9223372036854775807n;

export function openSourceChanges(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS solo_source_changes (
    change_id TEXT PRIMARY KEY, previous TEXT NOT NULL UNIQUE, final_seq TEXT NOT NULL,
    next_segment TEXT UNIQUE NOT NULL, next_binding TEXT UNIQUE NOT NULL,
    instance TEXT NOT NULL, generation TEXT NOT NULL, stream TEXT NOT NULL, offset INTEGER NOT NULL,
    device TEXT NOT NULL CHECK(json_valid(device)), digest TEXT NOT NULL, original BLOB NOT NULL,
    UNIQUE(instance,generation,stream)
  ) STRICT`);
}

function binding(profile, row) {
  if (!row) return { device: profile.device, segment: profile.segment, offset: 0n };
  const device = JSON.parse(row.device);
  return {
    device,
    segment: {
      ...profile.segment,
      segmentId: row.next_segment,
      bindingId: row.next_binding,
      sourceInstanceId: device.sourceInstanceId,
      sourceGeneration: device.sourceGeneration,
      streamId: device.streamId,
    },
    offset: BigInt(row.position),
  };
}

const columns = 'next_segment,next_binding,device,CAST(offset AS TEXT) AS position';
function findSource(db, profile, source) {
  if (sourceKeys.every((k) => profile.device[k] === source[k])) return binding(profile);
  const row = db
    .prepare('SELECT ' + columns + ' FROM solo_source_changes WHERE instance=? AND generation=? AND stream=?')
    .get(...sourceKeys.map((key) => source[key]));
  return row && binding(profile, row);
}

export function fileSourceChange(db, config, profile, order, bytes, digest) {
  if (!order || typeof order !== 'object' || !order.device || order.device.kind !== 'SIMULATOR')
    throw new ApiError(422, 'INVALID_SIMULATOR_REPLACEMENT');
  const change = validateRecord('Id', order.changeId);
  const previous = validateRecord('Id', order.previousSegmentId);
  if (
    order.workspaceId !== config.workspaceId ||
    order.meetId !== config.meetId ||
    order.profileId !== profile.profileId ||
    order.attemptId !== profile.segment.attemptId
  )
    throw new ApiError(409, 'SIMULATOR_REPLACEMENT_SCOPE');
  if (config.simulatorExchange) throw new ApiError(409, 'SIMULATOR_EXCHANGE_BINDING_FIXED');
  const recorded = db.prepare('SELECT digest FROM solo_source_changes WHERE change_id=?').get(change);
  if (recorded) {
    if (recorded.digest !== digest) throw new ApiError(409, 'SIMULATOR_CHANGE_CONTENT_CONFLICT');
    return false;
  }
  const current = binding(
    profile,
    db.prepare('SELECT ' + columns + ' FROM solo_source_changes ORDER BY rowid DESC LIMIT 1').get(),
  );
  if (previous !== current.segment.segmentId) throw new ApiError(409, 'SIMULATOR_REPLACEMENT_STALE');
  const final = BigInt(validateRecord('Counter', order.finalSeq));
  const boundary = current.offset + final;
  const largest = BigInt(
    db.prepare('SELECT CAST(COALESCE(MAX(seq),0) AS TEXT) AS position FROM solo_capture').get().position,
  );
  if (boundary < largest || boundary >= maxPosition) throw new ApiError(409, 'SIMULATOR_BOUNDARY_CONFLICT');
  const device = { kind: 'SIMULATOR', name: order.device.name };
  if (typeof device.name !== 'string' || !device.name.trim() || device.name.length > 160)
    throw new ApiError(422, 'INVALID_SIMULATOR_REPLACEMENT');
  for (const key of sourceKeys) device[key] = validateRecord('Id', order.device[key]);
  if (findSource(db, profile, device)) throw new ApiError(409, 'SIMULATOR_SOURCE_ALREADY_ENROLLED');
  db.prepare('INSERT INTO solo_source_changes VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(
    change,
    previous,
    order.finalSeq,
    randomUUID(),
    randomUUID(),
    device.sourceInstanceId,
    device.sourceGeneration,
    device.streamId,
    boundary,
    JSON.stringify(device),
    digest,
    bytes,
  );
  return true;
}

export function resolveSampleBinding(db, profile, sample) {
  // The regular parser reports malformed samples. Only resolve the identity of an actual simulator record.
  if (sample?.format !== 'saika.solo.simulator.v1') return binding(profile);
  if (!sourceKeys.every((key) => typeof sample[key] === 'string'))
    throw new ApiError(409, 'SIMULATOR_BINDING_MISMATCH');
  const source = findSource(db, profile, sample);
  if (!source) throw new ApiError(409, 'SIMULATOR_BINDING_MISMATCH');
  let seq;
  try {
    seq = BigInt(validateRecord('PositiveCounter', sample.sequence));
  } catch {
    throw new ApiError(422, 'INVALID_SOLO_SAMPLE');
  }
  const end = db.prepare('SELECT final_seq FROM solo_source_changes WHERE previous=?').get(source.segment.segmentId);
  if (end && seq > BigInt(end.final_seq)) throw new ApiError(409, 'SIMULATOR_CLOSED_SEGMENT');
  return source;
}

export function readSoloSources(db, profile) {
  const registered = hasTable(db, 'solo_source_changes');
  const rows = registered
    ? db.prepare('SELECT ' + columns + ',change_id,previous,final_seq FROM solo_source_changes ORDER BY rowid').all()
    : [];
  const sources = [binding(profile), ...rows.map((row) => binding(profile, row))];
  return sources.map((source, i) => {
    const { device, segment, offset } = source;
    const change = rows[i];
    const end = change ? offset + BigInt(change.final_seq) : maxPosition;
    const count = db
      .prepare('SELECT CAST(COUNT(*) AS TEXT) AS count FROM solo_capture WHERE seq>? AND seq<=?')
      .get(offset, end).count;
    if (!change) return { device, segment, observedCount: count };
    const observed = new Map();
    for (const row of db
      .prepare('SELECT CAST(seq-? AS TEXT) AS n FROM solo_capture WHERE seq>? AND seq<=?')
      .iterate(offset, offset, end))
      observed.set(row.n, true);
    const { missingRanges } = archiveRecoveryRequest(
      { ...segment, finalSeq: change.final_seq },
      device.sourceInstanceId,
      observed,
    );
    return {
      device,
      segment,
      observedCount: count,
      replacementId: change.change_id,
      finalSeq: change.final_seq,
      missingRanges,
    };
  });
}
