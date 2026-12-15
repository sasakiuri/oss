// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  lstatSync,
  rmSync,
  openSync,
  opendirSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as transportDigest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { runCli } from './app/cli.mjs';
import { NodeStore } from './app/node-store.mjs';
import { checkLedgerFile, openLedgerReader } from './ledger/ledger-format.mjs';
import { localLedgerPath } from './ledger/ledger-location.mjs';
import { hasTable } from './ledger/ledger-transaction.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';
import {
  fileSourceChange,
  openSourceChanges,
  readSoloSources,
  resolveSampleBinding,
} from './records/personal/solo-source-changes.mjs';
import {
  openSpectatorClock,
  readSpectatorRun,
  spectatorClockFormat,
  successorTiming,
} from './records/personal/spectator-clock.mjs';
import { spectatorEditions } from './records/personal/spectator-rule-editions.mjs';
import {
  claimFormat,
  enrollSharedSimulator,
  openSimulatorClaims,
  sharedSimulatorSources,
} from './simulator-registry.mjs';
import { startVenueSync } from './venue-sync/service.mjs';
import { VenueStore } from './venue-sync/store.mjs';
import { readVenueConfig } from './venue-sync/wire.mjs';
import { ApiError, problem, validateRecord } from './wire.mjs';

const maxOriginal = 64 * 1024;
const sourceFormat = 'saika.solo.simulator.v1';
const digestBytes = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 160)
    throw new Error('Supply a name of 1–160 characters.');
  return value.trim();
}

function writeNewFile(filename, bytes) {
  const dir = dirname(filename),
    temporary = join(dir, '.' + randomUUID());
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(temporary, filename);
    if (process.platform !== 'win32') {
      const directory = openSync(dir, 'r');
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    }
  } finally {
    unlinkSync(temporary);
  }
}

function initialize(dir, person, device, prior, shared = false) {
  const personName = label(person),
    deviceName = label(device);
  const config = {
    profile: 'solo',
    mode: 'ACTIVE',
    database: 'solo.sqlite',
    workspaceId: prior?.timing.previous.workspaceId ?? randomUUID(),
    meetId: randomUUID(),
    profileId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    person: { personId: prior?.personId ?? randomUUID(), name: personName },
    device: {
      kind: 'SIMULATOR',
      name: deviceName,
      sourceInstanceId: randomUUID(),
      sourceGeneration: randomUUID(),
      streamId: randomUUID(),
    },
    cellId: randomUUID(),
    segmentId: randomUUID(),
    bindingId: randomUUID(),
    attemptId: randomUUID(),
  };
  mkdirSync(dir, { mode: 0o700 });
  mkdirSync(join(dir, 'inbox'), { mode: 0o700 });
  mkdirSync(join(dir, 'rejected'), { mode: 0o700 });
  if (shared) config.sharedSource = enrollSharedSimulator(dir, config, writeNewFile);
  if (prior) {
    const { timing } = prior;
    if (timing.selection) writeNewFile(join(dir, 'adopted-rule.json'), timing.selection.bytes);
    writeNewFile(join(dir, 'observer.pub'), timing.observer);
    writeNewFile(join(dir, 'official.pub'), timing.official);
    config.spectatorClock = {
      runId: randomUUID(),
      stepId: randomUUID(),
      previous: timing.previous,
      ...(timing.selection && {
        rulePack: {
          file: 'adopted-rule.json',
          digest: timing.selection.edition.digest,
          stageId: timing.selection.edition.stageId,
        },
      }),
      durationSeconds: timing.durationSeconds,
      observerKeyFile: 'observer.pub',
      officialKeyFile: 'official.pub',
    };
  }
  writeNewFile(join(dir, 'node.json'), JSON.stringify(config, null, 2) + '\n');
  return {
    configuration: join(dir, 'node.json'),
    person: config.person,
    device: config.device,
    ...(shared && { registry: join(dir, 'registry'), workspaceId: config.workspaceId, cellId: config.cellId }),
  };
}

function readProfile(config) {
  if (config.profile !== 'solo' || config.device?.kind !== 'SIMULATOR')
    throw new Error('Expected a personal simulator profile.');
  const person = { personId: validateRecord('Id', config.person.personId), name: label(config.person.name) };
  const device = { kind: 'SIMULATOR', name: label(config.device.name) };
  for (const key of ['sourceInstanceId', 'sourceGeneration', 'streamId'])
    device[key] = validateRecord('Id', config.device[key]);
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

function readOriginal(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.size < 1 || file.size > maxOriginal) throw new ApiError(422, 'INVALID_SOLO_ORIGINAL');
    const bytes = Buffer.alloc(file.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== file.size) throw new ApiError(422, 'INVALID_SOLO_ORIGINAL');
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function parseOriginal(bytes) {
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
  if (['sourceInstanceId', 'sourceGeneration', 'streamId'].some((key) => device[key] !== sample[key]))
    throw new ApiError(409, 'SIMULATOR_BINDING_MISMATCH');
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

function openCell(db, profile) {
  db.exec(`CREATE TABLE IF NOT EXISTS solo_profile (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), identity TEXT NOT NULL CHECK(json_valid(identity))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS solo_capture (
    seq INTEGER PRIMARY KEY CHECK(seq>0), event TEXT UNIQUE NOT NULL, digest TEXT NOT NULL, original BLOB NOT NULL,
    record TEXT NOT NULL CHECK(json_valid(record))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS solo_history (
    seq INTEGER PRIMARY KEY REFERENCES solo_capture(seq), person TEXT NOT NULL, attempt TEXT NOT NULL, cell TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS solo_deliveries (
    id TEXT PRIMARY KEY, outcome TEXT NOT NULL, event TEXT, digest TEXT NOT NULL
  ) STRICT;`);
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

function receive(db, config, profile, id, bytes, venue, clock, claims, replacement) {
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

function openSimulatorExchange(db, config, profile, base) {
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
    db.exec(
      'CREATE TABLE IF NOT EXISTS simulator_exchange_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), identity TEXT NOT NULL) STRICT',
    );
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

function storageFailure(error) {
  return (
    ['EACCES', 'EPERM', 'ENOSPC', 'EDQUOT', 'EROFS', 'EIO'].includes(error.code) ||
    problem(error).body.code === 'STORAGE_FAULT'
  );
}

function faultReceipt(id, bytes) {
  return { id, outcome: 'STORAGE_FAULT', digest: digestBytes(bytes), unconfirmedBytes: bytes.length };
}

const deliveryName = /^([a-f0-9-]{36})(\.replacement)?\.json$/;
const unavailableMarker = (base) => join(base, 'rejected', 'owner-storage-unavailable');

function retainPending(base, name) {
  try {
    renameSync(join(base, 'inbox', name), join(base, 'rejected', name + '.storage-fault'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function markOwnerUnavailable(base) {
  try {
    writeNewFile(unavailableMarker(base), 'STORAGE_FAULT\n');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const inbox = opendirSync(join(base, 'inbox'));
  try {
    let entry;
    while ((entry = inbox.readSync())) {
      if (entry.isFile() && deliveryName.test(entry.name)) retainPending(base, entry.name);
    }
  } finally {
    inbox.closeSync();
  }
}

function retainedDelivery(base, id) {
  for (const suffix of ['.json', '.replacement.json']) {
    const name = id + suffix;
    const file = join(base, 'rejected', name + '.storage-fault');
    try {
      return { name, file, status: faultReceipt(id, readOriginal(file)) };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

function readReceipt(config, base, id) {
  validateRecord('Id', id);
  let result;
  try {
    result = inspect(config, base, '0', id);
  } catch (error) {
    if (!storageFailure(error)) throw error;
    const retained = retainedDelivery(base, id);
    if (!retained) throw error;
    return retained.status;
  }
  return result.outcome === 'PENDING' ? (retainedDelivery(base, id)?.status ?? result) : result;
}

function retryDelivery(config, base, id) {
  if (config.mode !== 'ACTIVE') throw new Error('The restored profile is read-only.');
  const result = readReceipt(config, base, id);
  if (result.outcome !== 'STORAGE_FAULT' || existsSync(unavailableMarker(base))) return result;
  const retained = retainedDelivery(base, id);
  if (!retained) return readReceipt(config, base, id);
  try {
    renameSync(retained.file, join(base, 'inbox', retained.name));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return readReceipt(config, base, id);
  }
  return { receiptId: id, outcome: 'QUEUED' };
}

export function startSolo(config, configFile) {
  if (config.mode !== 'ACTIVE') throw new Error('Use solo history to inspect a recovered personal ledger.');
  const profile = readProfile(config),
    base = dirname(resolve(configFile)),
    inbox = join(base, 'inbox');
  let store, venue, exchange, clock, claims;
  try {
    store = new NodeStore({
      workspaceId: config.workspaceId,
      meetId: config.meetId,
      nodeId: config.nodeId,
      ownerEpoch: config.ownerEpoch,
      mode: 'ACTIVE',
      database: resolve(base, config.database),
      blobQuotaBytes: 64 * 1024 * 1024,
    });
    openCell(store.db, profile);
    openSourceChanges(store.db);
    claims = openSimulatorClaims(store.db, config, base);
    clock = openSpectatorClock(store.db, config, base);
    venue = openSimulatorExchange(store.db, config, profile, base);
    rmSync(unavailableMarker(base), { force: true });
  } catch (error) {
    store?.close();
    if (storageFailure(error)) markOwnerUnavailable(base);
    throw error;
  }
  function drain() {
    const dir = opendirSync(inbox);
    try {
      let entry;
      while ((entry = dir.readSync())) {
        if (!entry.isFile()) continue;
        const match = deliveryName.exec(entry.name);
        if (!match) continue;
        const file = join(inbox, entry.name),
          id = match[1];
        let bytes;
        try {
          bytes = readOriginal(file);
          receive(store.db, config, profile, id, bytes, venue, clock, claims, Boolean(match[2]));
        } catch (error) {
          if (bytes && storageFailure(error)) {
            console.error(JSON.stringify(faultReceipt(id, bytes)));
            retainPending(base, entry.name);
            continue;
          }
          if (!(error instanceof ApiError)) throw error;
          renameSync(file, join(base, 'rejected', id + '-' + randomUUID() + '.json'));
          console.error('Personal capture rejected:', id, error.code);
          continue;
        }
        unlinkSync(file);
      }
    } finally {
      dir.closeSync();
    }
  }
  try {
    drain();
    if (venue) exchange = startVenueSync(venue);
  } catch (error) {
    store.close();
    throw error;
  }
  const timer = setInterval(() => {
    try {
      drain();
    } catch (error) {
      console.error('Personal capture inbox:', error.message);
    }
  }, 250);
  return {
    close() {
      clearInterval(timer);
      exchange?.close();
      store.close();
    },
  };
}

function inspect(config, base, after, receipt, action, requestedEdition) {
  const database = localLedgerPath(resolve(base, config.database));
  checkLedgerFile({ ...config, database, mode: 'REPLAY' });
  const db = openLedgerReader(database);
  try {
    db.exec('BEGIN');
    const profile = JSON.parse(db.prepare('SELECT identity FROM solo_profile WHERE singleton=1').get().identity);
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
        if (row) return { ...saved, response: JSON.parse(row.response) };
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
      history: rows.map((row) => ({ ...row, record: JSON.parse(row.record) })),
    };
  } finally {
    db.close();
  }
}

function nextMeet(config, base, directory, requestedEdition) {
  if (!directory) throw new Error('Supply a new profile directory for the next meet.');
  const destination = resolve(directory);
  if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('The next meet directory already exists.');
  const timing = inspect(config, base, null, null, 'next-meet', requestedEdition);
  const stage = mkdtempSync(join(dirname(destination), '.saika-next-meet-'));
  try {
    const fresh = join(stage, 'profile');
    const enrolled = initialize(fresh, config.person.name, config.device.name, {
      timing,
      personId: config.person.personId,
    });
    const { meetId, spectatorClock } = JSON.parse(readFileSync(enrolled.configuration, 'utf8'));
    if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('The next meet directory already exists.');
    renameSync(fresh, destination);
    return {
      configuration: join(destination, 'node.json'),
      meetId,
      runId: spectatorClock.runId,
      stepId: spectatorClock.stepId,
      previous: timing.previous,
      ...(timing.selection && {
        rulePack: {
          file: 'adopted-rule.json',
          digest: timing.selection.edition.digest,
          stageId: timing.selection.edition.stageId,
        },
      }),
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

runCli(import.meta.url, async () => {
  const {
    values,
    positionals: [action, directory, file],
  } = parseArgs({
    allowPositionals: true,
    options: {
      person: { type: 'string' },
      device: { type: 'string' },
      after: { type: 'string', default: '0' },
      edition: { type: 'string' },
      shared: { type: 'boolean' },
    },
  });
  if (!directory) throw new Error('Supply the personal profile directory.');
  const dir = resolve(directory);
  let result;
  if (action === 'init') result = initialize(dir, values.person, values.device, undefined, values.shared);
  else {
    const config = JSON.parse(readFileSync(join(dir, 'node.json'), 'utf8'));
    readProfile(config);
    if (action === 'submit' || action === 'replace-source') {
      if (config.mode !== 'ACTIVE') throw new Error('The restored profile is read-only.');
      const id = randomUUID();
      const suffix = action === 'replace-source' ? '.replacement.json' : '.json';
      const name = id + suffix;
      writeNewFile(join(dir, 'inbox', name), readOriginal(file));
      if (existsSync(unavailableMarker(dir))) {
        retainPending(dir, name);
        result = { receiptId: id, ...readReceipt(config, dir, id) };
      } else result = { receiptId: id, outcome: 'QUEUED' };
    } else if (action === 'receipt' && file) result = readReceipt(config, dir, file);
    else if (action === 'retry' && file) result = retryDelivery(config, dir, file);
    else if (['sources', 'clock-run', 'clock-editions'].includes(action))
      result = inspect(config, dir, values.after, null, action);
    else if (action === 'next-meet') result = nextMeet(config, dir, file, values.edition);
    else if (action === 'history') result = inspect(config, dir, values.after);
    else
      throw new Error(
        'Use init, submit, replace-source, sources, receipt, retry, history, clock-run, clock-editions or next-meet.',
      );
  }
  console.log(JSON.stringify(result));
});
