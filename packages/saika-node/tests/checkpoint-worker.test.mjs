// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

import { workDirectory } from './support/work-dir.mjs';

const MARKER = 'UNIQUE_WAL_MARKER_R7N1B1';

function createUncheckpointedWalDb(t) {
  const dir = workDirectory('checkpoint-worker');
  const database = join(dir, 'ledger.sqlite');
  const db = new DatabaseSync(database);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(v TEXT)');
  db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  db.prepare('INSERT INTO t VALUES (?)').run(MARKER);
  assert.equal(readFileSync(database).includes(MARKER), false, 'marker must begin only in the WAL');
  return { database, db };
}

async function withCheckpointWorker(database, state, check) {
  const worker = new Worker(new URL('../src/office-checkpoint.mjs', import.meta.url), {
    workerData: { database, nodeId: '0000', state: state.buffer },
    execArgv: [],
  });
  try {
    await once(worker, 'online');
    return await check(worker);
  } finally {
    worker.postMessage('close');
    Atomics.wait(state, 2, 0n, 5000);
    await worker.terminate();
  }
}

async function waitForCheckpoint(database, timeoutMs = 5000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (readFileSync(database).includes(MARKER)) return true;
    await sleep(25);
  }
  return readFileSync(database).includes(MARKER);
}

test('office-checkpoint defers WAL checkpoint when lastBusy is ahead of worker clock instead of wrapping unsigned', async (t) => {
  const { database } = createUncheckpointedWalDb(t);
  const state = new BigInt64Array(new SharedArrayBuffer(3 * BigInt64Array.BYTES_PER_ELEMENT));
  // Simulate a concurrent burst write whose timestamp is slightly ahead of the worker's performance.now().
  Atomics.store(state, 0, BigInt(Math.trunc(performance.now()) + 10_000));
  Atomics.store(state, 1, 1n);

  const checkpointedWhileBusy = await withCheckpointWorker(database, state, async () => {
    await sleep(300);
    return readFileSync(database).includes(MARKER);
  });
  assert.equal(checkpointedWhileBusy, false, 'worker must not treat negative quiet elapsed time as >= 2000 ms');
  assert.equal(readFileSync(database).includes(MARKER), true, 'close message must still run TRUNCATE checkpoint');
});

test('office-checkpoint handles a quiet interval longer than the signed 32-bit millisecond range', async (t) => {
  const { database } = createUncheckpointedWalDb(t);
  const state = new BigInt64Array(new SharedArrayBuffer(3 * BigInt64Array.BYTES_PER_ELEMENT));
  Atomics.store(state, 0, BigInt(Math.trunc(performance.now()) - 2 ** 31 - 60_000));
  Atomics.store(state, 1, 1n);

  const checkpointed = await withCheckpointWorker(database, state, () => waitForCheckpoint(database));
  assert.equal(checkpointed, true, 'long quiet intervals should allow a WAL checkpoint');
});

test('office-checkpoint runs WAL checkpoint once filing has been quiet for at least 2000 ms', async (t) => {
  const { database } = createUncheckpointedWalDb(t);
  const state = new BigInt64Array(new SharedArrayBuffer(3 * BigInt64Array.BYTES_PER_ELEMENT));
  Atomics.store(state, 0, BigInt(Math.trunc(performance.now()) - 2500));
  Atomics.store(state, 1, 1n);

  const checkpointed = await withCheckpointWorker(database, state, () => waitForCheckpoint(database));
  assert.equal(checkpointed, true, 'worker should checkpoint once quiet window has elapsed');
});

test('office-checkpoint defers WAL checkpoint while a burst happened less than 2000 ms ago', async (t) => {
  const { database } = createUncheckpointedWalDb(t);
  const state = new BigInt64Array(new SharedArrayBuffer(3 * BigInt64Array.BYTES_PER_ELEMENT));
  Atomics.store(state, 0, BigInt(Math.trunc(performance.now())));
  Atomics.store(state, 1, 1n);

  const checkpointedWhileBusy = await withCheckpointWorker(database, state, async () => {
    await sleep(300);
    return readFileSync(database).includes(MARKER);
  });
  assert.equal(checkpointedWhileBusy, false, 'worker must defer checkpointing during the 2000 ms quiet window');
  assert.equal(readFileSync(database).includes(MARKER), true, 'close message must still run TRUNCATE checkpoint');
});
