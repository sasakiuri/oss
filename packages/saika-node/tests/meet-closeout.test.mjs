// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { archivedOfficeInventory } from '../src/records/archive/archive-office-closeout.mjs';
import { closeoutCutMatches } from '../src/records/office/meet-closeout.mjs';

import { procedureOffice } from './support/procedure-office.mjs';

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

test('a closeout whose signed cut matches the ledger records the meet closure', (t) => {
  const office = procedureOffice(t);
  const { workspaceId, meetId } = office.config;
  const custodian = office.appoint({ role: 'TECHNICAL_DELEGATE', eligibleFunctions: ['CloseMeet'] });
  const actor = office.as('meet-custodian', {
    personId: custodian.personId,
    appointmentId: custodian.appointmentId,
    appointmentGeneration: custodian.generation,
  });
  const authority = office.upload();
  const fieldRegister = office.upload(
    Buffer.from(
      JSON.stringify({ format: 'saika-field-closeout-v1', workspaceId, meetId, runs: {}, claims: {}, evidence: {} }),
    ),
  );
  const { upload_id: authorityEvidenceId } = /** @type {any} */ (
    office.store.db.prepare('SELECT upload_id FROM blob_uploads WHERE expected_digest=?').get(authority)
  );
  const payload = {
    meetId,
    authorityEvidenceId,
    closeoutManifestDigest: 'sha256:' + '1'.repeat(64),
    unresolvedDispositionIds: [],
  };
  actor.authorityApprovals.push({
    workspaceId,
    meetId,
    principalId: actor.principalId,
    authorityId: randomUUID(),
    operation: 'CloseMeet',
    payloadDigest: digest(payload),
    validFrom: new Date(Date.now() - 60000).toISOString(),
    validUntil: new Date(Date.now() + 60000).toISOString(),
    verifiedByPersonId: randomUUID(),
    verificationMethod: 'Synthetic closeout approval',
    evidenceRefs: [{ kind: 'DOCUMENT', digest: authority }],
    archiveDigest: 'sha256:' + '2'.repeat(64),
    fieldRegisterDigest: fieldRegister,
  });
  const cmd = office.command('CloseMeet', payload, meetId);
  const { meetCloseout } = office.store;
  // The verified statement carries the cut the custodian signed: here, the ledger's own.
  const statement = archivedOfficeInventory(office.store.db, actor, fieldRegister, []);
  const prepared = { bytes: Buffer.from('{}'), statement, approval: meetCloseout.authorize(actor, cmd) };
  assert.deepEqual(meetCloseout.record(actor, cmd, prepared), {
    kind: 'meet-closures',
    id: meetId,
    schemaId: 'MeetClosureRecord',
    href: `/api/v3/resources/meet-closures/${meetId}`,
  });
  assert.equal(meetCloseout.get(actor, meetId).state, 'CLOSED');
});
