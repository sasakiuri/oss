// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { startRecordsOffice } from './support/records-office.mjs';

test('a registered collection plan that no longer reads as filed is a conflict, not an internal error', async (t) => {
  const { node, grant } = await startRecordsOffice(t);
  const { runId } = node.config.scheduledRuns[0].run;
  const { caseId } = node.config.scheduledRuns[0].collectionPlan;
  grant('schedule-organizer');
  const path = '/resources/runs/' + runId + '/collection';
  assert.equal((await node.call('GET', path)).status, 200);

  // Damage the ledger as a faulty copy would: the plan's filing no longer cites it. The immutability trigger is
  // lifted for the change and restored afterwards.
  const db = new DatabaseSync(join(node.dir, node.config.database));
  t.after(() => db.close());
  const trigger = /** @type {any} */ (
    db.prepare("SELECT sql FROM sqlite_schema WHERE name='preserve_case_receipt_update'").get()
  ).sql;
  const filing = /** @type {any} */ (db.prepare('SELECT rowid,record FROM case_receipts WHERE case_id=?').get(caseId));
  db.exec('DROP TRIGGER preserve_case_receipt_update');
  const write = (/** @type {string} */ record) =>
    db.prepare('UPDATE case_receipts SET record=? WHERE rowid=?').run(record, filing.rowid);
  write(JSON.stringify({ ...JSON.parse(filing.record), evidenceRefs: [] }));
  const refused = await node.call('GET', path);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'COLLECTION_PLAN_REVIEW_REQUIRED');
  assert.equal(refused.body.message, 'The selected plan is not part of the original filing');
  assert.equal(refused.body.retryable, false);
  write(filing.record);
  db.exec(trigger);
  assert.equal((await node.call('GET', path)).status, 200);
});
