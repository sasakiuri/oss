// SPDX-License-Identifier: MIT
// @ts-check
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

const state = new Int32Array(workerData.state);
const closed = () => {
  Atomics.store(state, 2, 1);
  Atomics.notify(state, 2);
};
process.once('exit', closed);
const db = new DatabaseSync(workerData.database);
db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=0');
const checkpoint = db.prepare('PRAGMA wal_checkpoint(PASSIVE)');
let lastCount = -1;
function checkpointWhenQuiet() {
  const count = Atomics.load(state, 1);
  const lastBusy = Atomics.load(state, 0);
  // Load lastBusy before reading the clock and keep the difference signed so a concurrent
  // burst timestamp ahead of this read cannot wrap unsigned past the 2000 ms quiet guard.
  const quietMs = (Math.trunc(performance.now()) - lastBusy) | 0;
  if (count === lastCount || quietMs < 2000) return;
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
