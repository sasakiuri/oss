// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { checkRemandReceipt } from '../src/records/cases/remand-orders.mjs';

test('a reserved rehearing requires its noticed order and a current original even after release', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const filing = { caseId: 'new-case', scope: { meetId: 'meet' }, caseKind: 'OTHER', remandDecisionId: 'remand' };
    const check = (payload = filing) => checkRemandReceipt(db, 'office', payload);
    check({ caseId: 'normal' });
    assert.throws(() => check(), { code: 'REMAND_FILING_MISMATCH' });
    migrateLedger(db);
    // The fixture holds procedure records without the case receipts they belong to.
    db.exec('PRAGMA foreign_keys=OFF');
    const write = (kind, id, version, record) =>
      db
        .prepare('INSERT INTO procedure_records VALUES(?,?,?,?,?,?,?,?)')
        .run('office', 'case', kind, id, version, 'person', '2026-12-01T00:00:00.000Z', JSON.stringify(record));
    const head = (version, decisionHeadId) =>
      db
        .prepare('INSERT INTO procedure_case_changes VALUES(?,?,?,?)')
        .run('office', 'first-case', version, JSON.stringify({ decisionHeadId }));
    write('appeal-remands', 'new-case', 1, {
      decisionId: 'remand',
      originalDecisionId: 'original',
      originalCaseId: 'first-case',
      scope: filing.scope,
      caseKind: 'OTHER',
    });
    const status = {
      currentHeadId: 'remand',
      reviewStatus: 'CURRENT',
      effectStatus: 'APPLIED',
      stayedEffectIds: [],
      noticeState: 'PENDING',
    };
    write('decision-status', 'remand', 1, status);
    write('decision-status', 'original', 1, { ...status, currentHeadId: 'original' });
    head(1, 'original');
    assert.throws(() => check(), { code: 'REMAND_RELEASE_REQUIRED' });
    write('decision-status', 'remand', 2, { ...status, noticeState: 'RECIPIENTS_CONFIRMED' });
    check();
    assert.throws(() => check({ ...filing, scope: { meetId: 'elsewhere' } }), { code: 'REMAND_FILING_MISMATCH' });
    head(2, 'revised');
    assert.throws(() => check(), { code: 'REMAND_RELEASE_REQUIRED' });
  } finally {
    db.close();
  }
});
