// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { resultGrantDigest } from '../src/app/auth.mjs';
import { migrateLedger } from '../src/ledger/schema.mjs';
import { authorityPayloadDigest } from '../src/procedure-validation.mjs';
import { FinalCertification } from '../src/records/results/final-certification.mjs';

test('final approval counts current grant generations and different people and accounts under the adopted profile', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const service = new FinalCertification(db, /** @type {any} */ ({ grantDigest: resultGrantDigest })),
    workspaceId = randomUUID(),
    scopeId = randomUUID(),
    meetId = randomUUID();
  const scopeDigest = authorityPayloadDigest(scopeId),
    actor = { workspaceId, scopeId, scopeDigest };
  const candidate = { candidateId: randomUUID(), candidateDigest: authorityPayloadDigest('sealed') };
  const now = Date.now(),
    grants = [];
  const review = (
    personId,
    principalId,
    validFrom = new Date(now - 1000).toISOString(),
    validUntil = new Date(now + 1000).toISOString(),
  ) => {
    const grant = {
      workspaceId,
      meetId,
      scopeId,
      scopeDigest,
      personId,
      principalId,
      grantId: randomUUID(),
      permission: 'result-reviewer',
      certificateFingerprint256: 'test certificate',
      validFrom,
      validUntil,
    };
    const approval = {
      ...actor,
      personId,
      principalId,
      ...candidate,
      approvalId: randomUUID(),
      grantId: grant.grantId,
      grantDigest: resultGrantDigest(grant),
    };
    db.prepare('INSERT INTO candidate_approvals VALUES(?,?,?,?,?,?)').run(
      workspaceId,
      scopeId,
      approval.approvalId,
      candidate.candidateId,
      JSON.stringify(approval),
      Buffer.from('{}'),
    );
    grants.push(grant);
    return grant;
  };
  const quorum = (profile, time = now) => service.approvals(actor, candidate, { meetId }, profile, grants, time);
  const person = randomUUID(),
    account = randomUUID();
  const original = review(person, account);
  assert.equal(quorum('club').length, 1);
  review(person, randomUUID());
  assert.throws(() => quorum('audited'), { code: 'CURRENT_APPROVAL_QUORUM_REQUIRED' });
  // An account shared by two people cannot count twice. Disable the other account before checking it.
  grants[1].revokedAt = new Date(now).toISOString();
  review(randomUUID(), account);
  assert.throws(() => quorum('audited'), { code: 'CURRENT_APPROVAL_QUORUM_REQUIRED' });
  const second = review(randomUUID(), randomUUID());
  assert.equal(quorum('audited').length, 2);
  second.revokedAt = new Date(now).toISOString();
  grants.push({ ...second, grantId: randomUUID(), revokedAt: undefined });
  assert.throws(() => quorum('audited'), { code: 'CURRENT_APPROVAL_QUORUM_REQUIRED' });
  assert.throws(() => quorum('club', Date.parse(original.validUntil)), { code: 'CURRENT_APPROVAL_QUORUM_REQUIRED' });

  const next = Date.parse(original.validUntil);
  const fractional = (time) => new Date(time).toISOString().replace('Z', '1Z');
  review(person, account, fractional(next), fractional(next + 1));
  assert.throws(() => quorum('club', next), { code: 'CURRENT_APPROVAL_QUORUM_REQUIRED' });
  assert.equal(quorum('club', next + 1).length, 1);
  assert.throws(() => quorum('club', next + 2), { code: 'CURRENT_APPROVAL_QUORUM_REQUIRED' });
});
