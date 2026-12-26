// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Readers of the case_receipts table: one immutable original receipt per case, written by CaseStore.

/**
 * @typedef {{ owner: string, meet_id: string, receipt_digest: string, record: string }} FiledReceiptRow
 * `owner` is the principal that filed the receipt; `record` the stored ProcedureCase JSON.
 */

/**
 * The filed receipt of a case, or undefined. With `meetId`, only a case of that meet.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {string} caseId
 * @param {{ meetId?: string }} [filter]
 * @returns {FiledReceiptRow | undefined}
 */
export function filedReceipt(db, workspace, caseId, { meetId } = {}) {
  const row =
    meetId === undefined
      ? db
          .prepare('SELECT owner,meet_id,receipt_digest,record FROM case_receipts WHERE workspace=? AND case_id=?')
          .get(workspace, caseId)
      : db
          .prepare(
            'SELECT owner,meet_id,receipt_digest,record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?',
          )
          .get(workspace, meetId, caseId);
  return /** @type {any} */ (row);
}

/**
 * The stored receipt records of a meet, in case order.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} workspace
 * @param {string} meetId
 * @returns {Iterable<{ record: string }>}
 */
export function meetReceipts(db, workspace, meetId) {
  return /** @type {any} */ (
    db
      .prepare('SELECT record FROM case_receipts WHERE workspace=? AND meet_id=? ORDER BY case_id')
      .iterate(workspace, meetId)
  );
}
