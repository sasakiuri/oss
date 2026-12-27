// SPDX-License-Identifier: Apache-2.0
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

/** A records office whose custodian is approved to close the meet with `unresolvedDispositionIds`. */
function closeoutOffice(t, unresolvedDispositionIds = []) {
  const office = procedureOffice(t, {
    config: {
      meetCloseout: {
        archiveDirectory: 'verified-archive',
        statementFile: 'signed-closeout.json',
        custodianPublicKeyFile: 'custodian.pem',
        originalFiles: [],
      },
    },
  });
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
    unresolvedDispositionIds,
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
  return { office, actor, fieldRegister, cmd };
}

test('closeout checks the exclusive expiry before preparing the archive and again before committing', async (t) => {
  const { office, actor, fieldRegister, cmd } = closeoutOffice(t);
  const { store } = office;
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const prepare = t.mock.method(store.meetCloseout, 'prepare', async () => {
    const statement = archivedOfficeInventory(store.db, actor, fieldRegister, []);
    const approval = store.meetCloseout.authorize(actor, cmd);
    t.mock.timers.setTime(now + 1);
    return { bytes: Buffer.from('{}'), statement, approval };
  });
  const submit = (/** @type {string} */ expiresAt) =>
    store.submit(actor, Buffer.from(JSON.stringify({ ...cmd, expiresAt })));
  const exact = new Date(now).toISOString();
  const expired = { status: 410, code: 'COMMAND_EXPIRED' };

  assert.throws(() => submit(exact), expired);
  assert.equal(prepare.mock.callCount(), 0);

  // The remaining tenth of a millisecond admits preparation, but is gone when it finishes.
  await assert.rejects(async () => submit(exact.replace('Z', '1Z')), expired);
  assert.equal(prepare.mock.callCount(), 1);
  assert.throws(() => store.meetCloseout.get(actor, office.config.meetId), { status: 404 });
});

test('a closeout whose signed cut matches the ledger records the meet closure', (t) => {
  const { office, actor, fieldRegister, cmd } = closeoutOffice(t);
  const { meetId } = office.config;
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

test('a closeout the ledger no longer supports is refused as a changed cut; a storage fault keeps its status', (t) => {
  const duplicate = randomUUID();
  const changed = closeoutOffice(t, [duplicate, duplicate]);
  const statement = archivedOfficeInventory(changed.office.store.db, changed.actor, changed.fieldRegister, []);
  const { meetCloseout } = changed.office.store;
  const prepare = (/** @type {any} */ cmd) => ({
    bytes: Buffer.from('{}'),
    statement,
    approval: meetCloseout.authorize(changed.actor, cmd),
  });
  // The reader refuses the repeated disposition ID: the records no longer support the signed cut.
  assert.throws(() => meetCloseout.record(changed.actor, changed.cmd, prepare(changed.cmd)), {
    status: 409,
    code: 'MEET_CLOSEOUT_CUT_CHANGED',
  });
  const faulty = closeoutOffice(t);
  const db = faulty.office.store.db;
  const signed = archivedOfficeInventory(db, faulty.actor, faulty.fieldRegister, []);
  db.prepare(
    'DELETE FROM blob_chunks WHERE upload_id=(SELECT upload_id FROM blob_uploads WHERE expected_digest=?)',
  ).run(faulty.fieldRegister);
  const approval = faulty.office.store.meetCloseout.authorize(faulty.actor, faulty.cmd);
  assert.throws(
    () =>
      faulty.office.store.meetCloseout.record(faulty.actor, faulty.cmd, {
        bytes: Buffer.from('{}'),
        statement: signed,
        approval,
      }),
    { status: 503, code: 'STORAGE_FAULT' },
  );
  assert.throws(() => faulty.office.store.meetCloseout.get(faulty.actor, faulty.office.config.meetId), { status: 404 });
});
