// SPDX-License-Identifier: MIT
// @ts-check
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { parentPort, workerData } from 'node:worker_threads';

import { rendererFor } from './result-candidates.mjs';
import { ApiError, problem } from './wire.mjs';

const { database, reservation } = workerData;
let db;
try {
  const start = once(parentPort, 'message');
  parentPort.postMessage({ ready: true });
  await start;
  const cut = JSON.parse(reservation.cut);
  const renderer = rendererFor(cut);
  if (renderer.digest !== reservation.renderer) throw new ApiError(409, 'RESERVED_RENDERER_UNAVAILABLE');
  db = new DatabaseSync(database, { readOnly: true });
  for (const segment of renderer.document(db, reservation, cut)) {
    if (segment === null) continue;
    // The records writer acknowledges persistence before the next batch enters the channel.
    const persisted = once(parentPort, 'message');
    parentPort.postMessage({ segment });
    await persisted;
  }
  parentPort.postMessage({ done: true });
} catch (error) {
  parentPort.postMessage({ problem: problem(error) });
} finally {
  db?.close();
  parentPort.close();
}
