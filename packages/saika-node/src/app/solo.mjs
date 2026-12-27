// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Personal installation, inbox delivery, storage-fault retry and service lifecycle.
import { randomUUID } from 'node:crypto';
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
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { enrollSharedSimulator, openSimulatorClaims } from '../records/personal/simulator-registry.mjs';
import {
  digestBytes,
  inspect,
  label,
  maxOriginal,
  openCell,
  openSimulatorExchange,
  readProfile,
  receive,
} from '../records/personal/solo-capture.mjs';
import { openSourceChanges } from '../records/personal/solo-source-changes.mjs';
import { openSpectatorClock } from '../records/personal/spectator-clock.mjs';
import { startVenueSync } from '../venue-sync/service.mjs';
import { ApiError, problem, validateRecord } from '../wire.mjs';

import { readAccessJson } from './access-json.mjs';
import { NodeStore } from './node-store.mjs';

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

export function initialize(dir, person, device, prior, shared = false) {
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

export function readReceipt(config, base, id) {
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

export function retryDelivery(config, base, id) {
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

export function nextMeet(config, base, directory, requestedEdition) {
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
    const { meetId, spectatorClock } = readAccessJson(enrolled.configuration);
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

export function submitOriginal(config, dir, file, replacement) {
  if (config.mode !== 'ACTIVE') throw new Error('The restored profile is read-only.');
  const id = randomUUID();
  const suffix = replacement ? '.replacement.json' : '.json';
  const name = id + suffix;
  writeNewFile(join(dir, 'inbox', name), readOriginal(file));
  if (existsSync(unavailableMarker(dir))) {
    retainPending(dir, name);
    return { receiptId: id, ...readReceipt(config, dir, id) };
  } else return { receiptId: id, outcome: 'QUEUED' };
}
