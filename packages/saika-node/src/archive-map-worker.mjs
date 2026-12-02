// SPDX-License-Identifier: MIT
import { parentPort, workerData } from 'node:worker_threads';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { validateRecord } from './wire.mjs';

let result;
try {
  result = { map: validateRecord('VenueResultSheet', parseWireJson(workerData)) };
} catch (error) {
  if (!(
    error instanceof SyntaxError ||
    error instanceof RangeError ||
    error instanceof TypeError ||
    error.code === 'INVALID_RECORD'
  ))
    throw error;
  result = { issue: 'INVALID_ARCHIVE_RESULT_MAP' };
}
parentPort.postMessage(result);
