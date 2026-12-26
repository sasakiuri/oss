// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

const state = new BigInt64Array(workerData.state);
const closed = () => {
  Atomics.store(state, 2, 1n);
  Atomics.notify(state, 2);
};
process.once('exit', closed);
const db = new DatabaseSync(workerData.database);
db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0');
const checkpoint = db.prepare('PRAGMA wal_checkpoint(PASSIVE)');
let lastCount = -1n;
function checkpointWhenQuiet() {
  const count = Atomics.load(state, 1);
  const lastBusy = Atomics.load(state, 0);
  // Load lastBusy before reading the clock and keep the difference signed so a concurrent
  // burst timestamp ahead of this read cannot wrap unsigned past the 2000 ms quiet guard.
  const quietMs = BigInt(Math.trunc(performance.now())) - lastBusy;
  if (count === lastCount || quietMs < 2000n) return;
  checkpoint.get();
  lastCount = count;
}

// Spread checkpoint I/O across venues that started at the same time.
let interval;
const initial = setTimeout(
  () => {
    checkpointWhenQuiet();
    interval = setInterval(checkpointWhenQuiet, 4000);
  },
  parseInt(workerData.nodeId.slice(-4), 16) % 4000,
);
parentPort.once('message', () => {
  clearTimeout(initial);
  clearInterval(interval);
  try {
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } finally {
    db.close();
    closed();
    parentPort.close();
  }
});
