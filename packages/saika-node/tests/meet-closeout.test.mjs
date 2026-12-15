// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import { closeoutCutMatches } from '../src/records/office/meet-closeout.mjs';

// A live closeout inventory as the ledger returns it: rows with a null prototype inside plain objects.
function liveInventory() {
  const db = new DatabaseSync(':memory:');
  try {
    const rows = db
      .prepare(
        `SELECT 'CLOSED' AS lifecycle,'RESOLVED' AS closure,2 AS count
        UNION ALL SELECT 'OPEN',NULL,1 ORDER BY lifecycle`,
      )
      .all();
    const stream = db.prepare("SELECT 'venue-1' AS sender,'4' AS frontier").get();
    return {
      cases: { total: 3, resolved: 2, requiringReview: 1, byDisposition: rows },
      uploads: { open: 0, failed: 0 },
      activeEvidenceHolds: [],
      fieldResources: { runsNotEnded: [], claimsRequiringReview: [] },
      meetCloseout: { caseDispositions: { dispositionIds: [] } },
      exchange: { transportState: 'CONNECTED', streams: [stream] },
    };
  } finally {
    db.close();
  }
}

test('a closeout cut compares ledger rows with the signed statement by value, not by prototype', () => {
  const live = liveInventory();
  assert.equal(Object.getPrototypeOf(live.cases.byDisposition[0]), null);
  const statement = JSON.parse(JSON.stringify({ ...live, exchange: { ...live.exchange, transportState: 'OFFLINE' } }));
  assert.equal(closeoutCutMatches(live, statement), true);
  // The option form behaves as the earlier positional `true` did, and the prototype check would refuse the cut.
  assert.equal(isDeepStrictEqual(live.cases, statement.cases, { skipPrototype: true }), true);
  assert.equal(isDeepStrictEqual(live.cases, statement.cases, /** @type {any} */ (true)), true);
  assert.equal(isDeepStrictEqual(live.cases, statement.cases), false);

  const changedCount = structuredClone(statement);
  changedCount.cases.byDisposition[0].count = 3;
  assert.equal(closeoutCutMatches(live, changedCount), false);
  const changedStream = structuredClone(statement);
  changedStream.exchange.streams[0].frontier = '5';
  assert.equal(closeoutCutMatches(live, changedStream), false);
  const changedHolds = structuredClone(statement);
  changedHolds.activeEvidenceHolds.push({ holdId: 'h' });
  assert.equal(closeoutCutMatches(live, changedHolds), false);
});
