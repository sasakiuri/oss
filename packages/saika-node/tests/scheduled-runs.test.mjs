// SPDX-License-Identifier: Apache-2.0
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

test('registered plan reporting preserves separate storage and document errors', async (t) => {
  const { node, grant } = await startRecordsOffice(t);
  const { run, collectionPlan } = node.config.scheduledRuns[0];
  grant('schedule-organizer');
  const path = '/resources/runs/' + run.runId + '/collection';
  const db = new DatabaseSync(join(node.dir, node.config.database));
  t.after(() => db.close());
  const { id, bytes } = /** @type {{id:string,bytes:Uint8Array}} */ (
    db
      .prepare(
        `SELECT u.upload_id as id,c.bytes
 FROM blob_uploads u JOIN blob_chunks c USING(workspace,upload_id)
 WHERE u.expected_digest=? AND c.start_byte=0`,
      )
      .get(collectionPlan.planDigest)
  );
  const check = async (status, code) => {
    const reply = await node.call('GET', path);
    assert.equal(reply.status, status);
    assert.equal(reply.body.code, code);
  };
  // Model different damaged copies of the plan on the private test ledger, retaining its recorded size.
  const overwrite = (content) =>
    db
      .prepare('UPDATE blob_chunks SET bytes=? WHERE upload_id=? AND start_byte=0')
      .run(Buffer.from(content.padEnd(bytes.length)), id);
  overwrite('{');
  await check(500, 'INTERNAL_ERROR');
  overwrite('{}');
  await check(422, 'INVALID_RECORD');
  db.prepare('DELETE FROM blob_chunks WHERE upload_id=?').run(id);
  await check(503, 'STORAGE_FAULT');
  db.prepare('DELETE FROM blob_uploads WHERE upload_id=?').run(id);
  await check(404, 'NOT_FOUND');
});
