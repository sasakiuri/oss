// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { composeStores } from '../src/app/composition.mjs';
import { roles } from '../src/app/roles.mjs';
import { AuthorityRegistry } from '../src/authority-registry.mjs';
import { migrateLedger } from '../src/ledger/schema.mjs';
import { authorityPayloadDigest } from '../src/procedure-validation.mjs';
import { appointmentInTerm } from '../src/records/authority/delegations.mjs';
import { BlobStore } from '../src/records/evidence/blob-store.mjs';
import { resolvePublicationBasis } from '../src/rule-manifest.mjs';
import { validateRecord } from '../src/wire.mjs';

const now = Date.parse('2026-06-01T12:00:00Z');

function sample(operation) {
  return structuredClone(fixtures.find((x) => x.operation === operation).value);
}

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const workspace = randomUUID(),
    meet = randomUUID(),
    authorityId = randomUUID();
  const registrar = {
    permission: 'authority-registrar',
    workspaceId: workspace,
    meetId: meet,
    principalId: randomUUID(),
    authorityApprovals: [],
  };
  const scope = { meetId: meet, coverage: 'MEET', eventIds: [], roundIds: [], attemptIds: [], cellIds: [] };
  const blobs = new BlobStore(db, { clock: () => now });
  const registry = new AuthorityRegistry(db, { blobs, clock: () => now });
  const bytes = Buffer.from('Synthetic local verification evidence');
  const doc = {
    uploadId: randomUUID(),
    expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    expectedSize: String(bytes.length),
    mediaType: 'text/plain',
    scope,
  };
  blobs.begin(workspace, registrar.principalId, doc, '2026-06-02T12:00:00Z');
  blobs.put(workspace, registrar.principalId, doc.uploadId, 0, bytes.length, bytes);
  blobs.complete(workspace, registrar.principalId, doc);
  const refs = [{ kind: 'DOCUMENT', digest: doc.expectedDigest }];
  function cmd(operation) {
    const c = sample(operation);
    c.workspaceId = workspace;
    c.commandId = randomUUID();
    if (operation === 'RegisterAuthorityPolicy') {
      c.payload.policy.scope = scope;
      c.payload.policy.ruleRefs[0].documentDigest = doc.expectedDigest;
      c.payload.approvalEvidence = refs;
    }
    if (operation === 'RegisterOfficialAppointment') {
      Object.assign(c.payload.appointment, {
        scope,
        generation: '0',
        appointingAuthorityId: authorityId,
        instrumentRefs: refs,
      });
      c.payload.appointment.basis[0].documentDigest = doc.expectedDigest;
    }
    if (operation === 'EndOfficialAppointment') c.payload.evidenceRefs = refs;
    if (operation === 'RegisterProcedureBundle') {
      const b = c.payload.bundle;
      Object.assign(b, {
        scope,
        noticePolicies: [],
        deadlinePolicies: [],
        appealPolicies: [],
        publicationPolicies: [],
        activation: 'UNVERIFIED',
      });
      seal(b);
      c.payload.authorityEvidence = refs;
    }
    return c;
  }
  function approve(command, extra = {}) {
    const pin = {
      workspaceId: workspace,
      meetId: meet,
      principalId: registrar.principalId,
      authorityId,
      operation: command.operation,
      payloadDigest: authorityPayloadDigest(command.payload),
      validFrom: '2026-06-01T00:00:00Z',
      validUntil: '2026-06-02T00:00:00Z',
      verifiedByPersonId: randomUUID(),
      verificationMethod: 'Synthetic face-to-face appointment review',
      evidenceRefs: refs,
      ...extra,
    };
    if (command.operation === 'RegisterOfficialAppointment')
      Object.assign(pin, { qualificationEvidenceRefs: refs, compatibilityEvidenceRefs: refs }, extra);
    registrar.authorityApprovals.push(pin);
    return pin;
  }
  function apply(c, actor = registrar) {
    return registry.apply(workspace, actor, c, Buffer.from(JSON.stringify(c, null, 2)));
  }
  return { workspace, meet, scope, db, registrar, registry, blobs, doc, refs, cmd, approve, apply };
}

function seal(bundle) {
  const { bundleDigest: _old, ...values } = bundle;
  bundle.bundleDigest = authorityPayloadDigest(values);
}

test('compares the exact start, expiry and early ending of an appointment with the office clock', (t) => {
  const f = setup(t);
  const appointment = {
    ...f.cmd('RegisterOfficialAppointment').payload.appointment,
    validFrom: '2026-06-01T12:00:00.0000Z',
    validUntil: '2026-06-01T12:00:00.0001Z',
  };
  assert.equal(validateRecord('Appointment', appointment), appointment);
  assert.throws(() => validateRecord('Appointment', { ...appointment, validUntil: '2026-06-01T12:00:00Z' }), {
    code: 'INVALID_RECORD',
  });
  assert.equal(appointmentInTerm(appointment, f.scope, now), true);
  assert.equal(appointmentInTerm(appointment, f.scope, now + 1), false);
  const later = { ...appointment, validFrom: appointment.validUntil, validUntil: '2026-06-02T00:00:00Z' };
  assert.equal(appointmentInTerm(later, f.scope, now), false);
  assert.equal(appointmentInTerm(later, f.scope, now + 1), true);
  const ended = { ...appointment, validUntil: later.validUntil, endedAt: appointment.validUntil };
  assert.equal(appointmentInTerm(ended, f.scope, now), true);
  assert.equal(appointmentInTerm(ended, f.scope, now + 1), false);
});

test('offers and files exactly the approval active at this clock tick', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const f = setup(t);
  const command = f.cmd('RegisterAuthorityPolicy');
  const operation = command.operation;
  f.approve(command, { validFrom: '2026-06-01' });
  const future = f.approve(command, { validFrom: '2026-06-01T12:00:00.0001Z' });
  const available = () => roles['authority-registrar'].available({}, f.registrar, [operation]);
  assert.deepEqual(available(), []);
  assert.throws(() => f.apply(command), { code: 'LOCAL_APPROVAL_REQUIRED' });
  const current = f.approve(command, { validFrom: '2026-06-01T12:00:00Z', validUntil: future.validFrom });
  assert.deepEqual(available(), [operation]);
  const ref = f.apply(command);
  const stored = f.db.prepare('SELECT approval FROM authority_registry WHERE id=?').get(ref.id);
  assert.equal(JSON.parse(stored.approval).verifiedByPersonId, current.verifiedByPersonId);
});

test('authority approvals and recorded timestamps follow the application clock', (t) => {
  const f = setup(t);
  const when = now;
  const stores = composeStores(f.db, { workspaceId: f.workspace, meetId: f.meet }, false, {
    commitDelivery: () => {},
    clock: () => when,
  });
  try {
    const command = f.cmd('RegisterAuthorityPolicy');
    f.approve(command);
    const ref = stores.authority.apply(f.workspace, f.registrar, command, Buffer.from(JSON.stringify(command)));
    assert.equal(ref.kind, 'authority-policies');
    assert.equal(
      f.db.prepare('SELECT recorded_at FROM authority_registry WHERE id=?').get(ref.id).recorded_at,
      new Date(when).toISOString(),
    );
  } finally {
    stores.candidates.close();
    stores.archivedInputs.reader.close();
  }
});

test('registers only authorized draft policy revisions with retained sources and exact-version reads', (t) => {
  const f = setup(t);
  const request = f.cmd('RegisterAuthorityPolicy');
  const { policy } = request.payload;
  const readRevision = (revision) =>
    f.registry.get(f.workspace, f.registrar, 'authority-policies', policy.policyId, revision);
  assert.throws(() => f.apply(request), { code: 'LOCAL_APPROVAL_REQUIRED' });
  f.approve(request);
  assert.equal(f.apply(request).kind, 'authority-policies');
  assert.deepEqual(readRevision('0'), policy);
  const next = structuredClone(request);
  Object.assign(next.payload.policy, { policyRevision: '1', decisionKind: 'revised draft' });
  f.approve(next);
  f.apply(next);
  assert.deepEqual(readRevision(), next.payload.policy);
  assert.deepEqual(readRevision('0'), policy);
  assert.throws(() => readRevision('2'), { code: 'NOT_FOUND' });
  assert.throws(() => readRevision('01'), { code: 'INVALID_RECORD' });
  for (const activation of ['VERIFIED_FOR_EVENT', 'TEST_ONLY']) {
    const activated = structuredClone(next);
    Object.assign(activated.payload.policy, { policyRevision: '2', activation });
    f.approve(activated);
    assert.throws(() => f.apply(activated), { code: 'RULE_ACTIVATION_UNAVAILABLE' });
  }
  const noApproval = structuredClone(next);
  noApproval.payload.policy.policyRevision = '2';
  noApproval.payload.approvalEvidence = [];
  f.approve(noApproval);
  assert.throws(() => f.apply(noApproval), { code: 'AUTHORITY_EVIDENCE_REQUIRED' });
  noApproval.payload.approvalEvidence = f.refs;
  noApproval.payload.policy.ruleRefs[0].documentDigest = 'sha256:' + 'a'.repeat(64);
  f.approve(noApproval);
  assert.throws(() => f.apply(noApproval), { status: 404 });
  assert.deepEqual(readRevision(), next.payload.policy);
});

test('requires an exact action-specific local pin, current registrar, verified mandate and eligibility records', (t) => {
  const f = setup(t);
  const c = f.cmd('RegisterOfficialAppointment');
  assert.throws(() => f.apply(c), { code: 'LOCAL_APPROVAL_REQUIRED' });
  const pin = f.approve(c);
  for (const altered of [{ permission: 'case-clerk' }, { workspaceId: randomUUID() }]) {
    assert.throws(() => f.apply(c, { ...f.registrar, ...altered }), { code: 'ACCESS_DENIED' });
  }
  for (const altered of [{ meetId: randomUUID() }, { principalId: randomUUID() }]) {
    assert.throws(() => f.apply(c, { ...f.registrar, ...altered }), { code: 'LOCAL_APPROVAL_REQUIRED' });
  }
  const changed = structuredClone(c);
  changed.payload.appointment.eligibleFunctions = ['UNAPPROVED'];
  assert.throws(() => f.apply(changed), { code: 'LOCAL_APPROVAL_REQUIRED' });
  for (const change of [
    { operation: 'RegisterProcedureBundle' },
    { validUntil: '2026-06-01T12:00:00Z' },
    { validFrom: '2026-06-01T12:00:01Z' },
    { revokedAt: '2026-05-31T00:00:00Z' },
  ]) {
    assert.throws(() => f.apply(c, { ...f.registrar, authorityApprovals: [{ ...pin, ...change }] }), {
      code: 'LOCAL_APPROVAL_REQUIRED',
    });
  }
  assert.throws(() => f.apply(c, { ...f.registrar, authorityApprovals: [{ ...pin, compatibilityEvidenceRefs: [] }] }), {
    code: 'AUTHORITY_EVIDENCE_REQUIRED',
  });
  assert.throws(
    () =>
      f.apply(c, {
        ...f.registrar,
        authorityApprovals: [
          { ...pin, qualificationEvidenceRefs: [{ ...f.refs[0], digest: 'sha256:' + 'e'.repeat(64) }] },
        ],
      }),
    { status: 404 },
  );
  const id = f.apply(c).id;
  assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'appointments', id), c.payload.appointment);
  assert.deepEqual(f.registry.list(f.workspace, f.registrar, 'appointments', null, 8), [id]);
});

test('retains every generation and the raw enrollment, ends once and allows retransmission without undoing the ending', (t) => {
  const f = setup(t);
  const c = f.cmd('RegisterOfficialAppointment');
  f.approve(c);
  const id = f.apply(c).id;
  const finish = f.cmd('EndOfficialAppointment');
  Object.assign(finish.payload, {
    appointmentId: id,
    expectedGeneration: '0',
    effectiveAt: '2026-07-01T00:00:00Z',
    reason: 'Reassigned',
  });
  const unexplained = { ...finish, payload: { ...finish.payload, reason: '　' } };
  f.approve(unexplained);
  assert.throws(() => f.apply(unexplained), { code: 'APPOINTMENT_END_REASON_REQUIRED' });
  assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'appointments', id), c.payload.appointment);
  f.approve(finish);
  assert.equal(f.apply(finish).id, id);
  assert.equal(f.apply({ ...finish, commandId: randomUUID() }).id, id);
  assert.equal(f.apply({ ...c, commandId: randomUUID() }).id, id);
  const status = f.registry.get(f.workspace, f.registrar, 'appointments', id);
  assert.equal(status.generation, '1');
  assert.equal(status.endedAt, finish.payload.effectiveAt);
  assert.equal(status.validUntil, c.payload.appointment.validUntil);
  assert.equal(status.endReason, 'Reassigned');
  const rows = f.db.prepare('SELECT record,source_command,approval FROM authority_registry ORDER BY version').all();
  assert.equal(rows.length, 2);
  assert.deepEqual(JSON.parse(rows[0].record), c.payload.appointment);
  assert.deepEqual(Buffer.from(rows[0].source_command), Buffer.from(JSON.stringify(c, null, 2)));
  assert.equal(JSON.parse(rows[0].approval).verifiedByPersonId, f.registrar.authorityApprovals[0].verifiedByPersonId);
  assert.throws(() => f.db.exec('DELETE FROM authority_registry'), /Immutable/);
  const stale = structuredClone(c);
  stale.payload.appointment.personId = randomUUID();
  f.approve(stale);
  assert.throws(() => f.apply(stale), { code: 'REGISTRY_VERSION_CONFLICT' });
  stale.payload.appointment.generation = '2';
  f.approve(stale);
  f.apply(stale);
  assert.equal(
    f.registry.get(f.workspace, f.registrar, 'appointments', id).personId,
    stale.payload.appointment.personId,
  );
  assert.deepEqual(
    f.registry.list(f.workspace, { ...f.registrar, principalId: randomUUID() }, 'appointments', null, 8),
    [],
  );
  assert.throws(() => f.registry.get(f.workspace, { ...f.registrar, meetId: randomUUID() }, 'appointments', id), {
    status: 404,
  });
});

test('stores an immutable draft bundle, rejects changed content and holds activation until referenced event authority exists', (t) => {
  const f = setup(t);
  const c = f.cmd('RegisterProcedureBundle');
  f.approve(c);
  const { id } = f.apply(c);
  assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'procedure-bundles', id), c.payload.bundle);
  const changed = structuredClone(c);
  changed.payload.bundle.revision = '1';
  f.approve(changed);
  assert.throws(() => f.apply(changed), { code: 'BUNDLE_DIGEST_MISMATCH' });
  seal(changed.payload.bundle);
  f.approve(changed);
  f.apply(changed);
  for (const activation of ['VERIFIED_FOR_EVENT', 'TEST_ONLY']) {
    const activationAttempt = structuredClone(changed);
    Object.assign(activationAttempt.payload.bundle, { revision: '2', activation });
    seal(activationAttempt.payload.bundle);
    f.approve(activationAttempt);
    assert.throws(() => f.apply(activationAttempt), { code: 'RULE_ACTIVATION_UNAVAILABLE' });
  }
  assert.equal(f.registry.get(f.workspace, f.registrar, 'procedure-bundles', id).activation, 'UNVERIFIED');
});

test('respects the appointing authority, event scope, revision conflicts, rollback and read-only recovery', (t) => {
  const f = setup(t);
  const c = f.cmd('RegisterOfficialAppointment');
  const keeper = f.approve(c);
  assert.throws(() => f.apply(c, { ...f.registrar, authorityApprovals: [{ ...keeper, authorityId: randomUUID() }] }), {
    code: 'APPOINTING_AUTHORITY_MISMATCH',
  });
  const mismatch = structuredClone(c);
  mismatch.payload.appointment.scope.meetId = randomUUID();
  f.approve(mismatch);
  assert.throws(() => f.apply(mismatch), { code: 'SCOPE_DENIED' });
  f.db.exec('BEGIN IMMEDIATE');
  const ref = f.apply(c);
  f.db.exec('ROLLBACK');
  assert.throws(() => f.registry.get(f.workspace, f.registrar, ref.kind, ref.id), { status: 404 });
  f.apply(c);
  const end = f.cmd('EndOfficialAppointment');
  Object.assign(end.payload, { appointmentId: ref.id, expectedGeneration: '5' });
  f.approve(end);
  assert.throws(() => f.apply(end), { code: 'APPOINTMENT_GENERATION_STALE' });
  f.db.exec('PRAGMA query_only=ON');
  const reader = new AuthorityRegistry(f.db, { blobs: f.blobs, readOnly: true });
  assert.deepEqual(reader.get(f.workspace, f.registrar, ref.kind, ref.id), c.payload.appointment);
  assert.throws(() => reader.apply(f.workspace, f.registrar, c, Buffer.from('{}')), { code: 'READ_ONLY_MODE' });
});

test('adopts an exact policy and closed procedure at the event, with appointed verifiers and the original materials', async (t) => {
  const f = setup(t);
  const rule = f.cmd('ConfirmRuleManifest');
  const manifest = rule.payload.manifest;
  const official = f.cmd('RegisterOfficialAppointment');
  const app = official.payload.appointment;
  Object.assign(app, {
    validFrom: '2026-01-01T00:00:00Z',
    validUntil: '2027-01-01T00:00:00Z',
    eligibleFunctions: ['ConfirmRuleManifest'],
  });
  f.approve(official);
  f.apply(official);
  const registration = f.cmd('RegisterAuthorityPolicy');
  const { policy } = registration.payload;
  policy.ruleRefs[0].edition = 'Synthetic domestic edition';
  const document = { ...policy.ruleRefs[0], verification: 'EVENT_ADOPTED' };
  const procedure = f.cmd('RegisterProcedureBundle');
  const { bundle } = procedure.payload;
  bundle.noticePolicies.push({
    policyId: policy.noticePolicyId,
    purpose: 'DECISION_SERVICE',
    allowedChannels: ['PERSONAL_DELIVERY'],
    deadlinePolicyId: null,
    ruleRefs: [document],
  });
  bundle.appealPolicies.push({
    policyId: policy.appealPolicyId,
    scope: f.scope,
    ordinaryAppealAllowed: false,
    standing: ['ATHLETE'],
    admissibilityAuthorityPolicyId: policy.policyId,
    meritsAuthorityPolicyId: null,
    deadlinePolicyId: null,
    automaticStay: 'NONE',
    stayScopePolicyId: null,
    correctionAuthorityPolicyId: null,
    finalityRuleRefs: [document],
    feePolicyRef: null,
  });
  const publication = {
    policyId: randomUUID(),
    purpose: 'FINAL_RESULTS',
    requiredOfficialRoles: ['CLERK'],
    allowAnnotatedUnresolvedProtests: false,
    requireNoUninterpretedInput: true,
    requireReceiptCoverage: true,
    requireAllRelatedDecisionEffectsApplied: true,
    ruleRefs: [document],
  };
  bundle.publicationPolicies.push(publication);
  seal(bundle);
  f.approve(procedure);
  f.apply(procedure);
  f.approve(registration);
  f.apply(registration);
  const attest = {
    appointmentId: app.appointmentId,
    personId: app.personId,
    generation: app.generation,
    evidenceRefs: f.refs,
  };
  const pin = {
    policyId: policy.policyId,
    policyRevision: policy.policyRevision,
    policyDigest: authorityPayloadDigest(policy),
  };
  Object.assign(manifest, {
    revision: '1',
    scope: f.scope,
    jurisdiction: 'JRSF',
    documents: [document],
    activation: 'VERIFIED_FOR_EVENT',
    adoptionEvidence: [
      {
        documentId: document.documentId,
        printing: 'Local edition 1',
        effectiveDate: '2026-01-01',
        adoptionReference: 'Meet resolution 1',
        corrigenda: 'None recorded',
        variations: 'None recorded',
        participantCategory: 'All entrants',
      },
    ],
    calculationBundleDigest: f.doc.expectedDigest,
    procedureBundleDigest: bundle.bundleDigest,
    verifiedByAppointmentIds: [app.appointmentId],
    authorityPolicyPins: [pin],
  });
  rule.targetId = manifest.manifestId;
  assert.throws(() => f.registry.resolvePolicy(f.workspace, f.meet, policy.policyId), {
    code: 'RULE_ADOPTION_REQUIRED',
  });
  for (const change of [
    { documents: [{ ...document, verification: 'TEXT_VERIFIED' }] },
    { authorityPolicyPins: [{ ...pin, policyDigest: 'sha256:' + '1'.repeat(64) }] },
    { procedureBundleDigest: 'sha256:' + '1'.repeat(64) },
    { calculationBundleDigest: 'sha256:' + 'f'.repeat(64) },
    { adoptionEvidence: [{ ...manifest.adoptionEvidence[0], documentId: randomUUID() }] },
  ]) {
    const bad = structuredClone(rule);
    Object.assign(bad.payload.manifest, change);
    f.approve(bad, { verifierAttestations: [attest] });
    assert.throws(() => f.apply(bad));
  }
  const approval = f.approve(rule, { verifierAttestations: [{ ...attest, generation: '1' }] });
  assert.throws(() => f.apply(rule), { code: 'VERIFIER_NOT_AUTHORIZED' });
  approval.verifierAttestations = [attest];
  assert.equal(f.apply(rule).kind, 'rules');
  assert.deepEqual(f.registry.resolvePolicy(f.workspace, f.meet, policy.policyId), { manifest, policy, bundle });
  assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'rules', manifest.manifestId, '1'), manifest);
  assert.throws(() => f.registry.resolvePolicy(f.workspace, randomUUID(), policy.policyId), {
    code: 'RULE_ADOPTION_REQUIRED',
  });
  const ruleInput = {
    kind: 'RULE',
    id: manifest.manifestId,
    revision: manifest.revision,
    digest: authorityPayloadDigest(manifest),
  };
  const engineInput = { kind: 'ENGINE', id: randomUUID(), revision: '1', digest: manifest.calculationBundleDigest };
  const publicationBasis = (basis = [ruleInput, engineInput], purpose = 'FINAL_RESULTS', scope = f.scope) =>
    resolvePublicationBasis(f.db, f.workspace, scope, basis, purpose);
  assert.equal(publicationBasis().policyDigest, authorityPayloadDigest(publication));
  for (const [basis, purpose, scope, code] of [
    [[{ ...ruleInput, revision: '0' }, engineInput], undefined, undefined, 'PUBLICATION_RULE_NOT_CURRENT'],
    [
      [ruleInput, { ...engineInput, digest: authorityPayloadDigest('other engine') }],
      undefined,
      undefined,
      'PUBLICATION_ENGINE_NOT_ADOPTED',
    ],
    [[ruleInput], undefined, undefined, 'PUBLICATION_ENGINE_NOT_ADOPTED'],
    [undefined, 'PRELIMINARY_RESULTS', undefined, 'PUBLICATION_POLICY_UNRESOLVED'],
    [undefined, undefined, { ...f.scope, meetId: randomUUID() }, 'PUBLICATION_RULE_NOT_CURRENT'],
  ])
    assert.throws(() => publicationBasis(basis, purpose, scope), { code });
  await t.test('a publication clause verified only as text cannot be adopted for final results', () => {
    const draft = structuredClone(procedure);
    const changed = draft.payload.bundle;
    changed.bundleId = randomUUID();
    draft.targetId = changed.bundleId;
    changed.publicationPolicies[0].ruleRefs = [{ ...document, verification: 'TEXT_VERIFIED' }];
    seal(changed);
    f.approve(draft);
    f.apply(draft);
    const confirmation = structuredClone(rule);
    confirmation.payload.expectedManifestRevision = '1';
    Object.assign(confirmation.payload.manifest, { revision: '2', procedureBundleDigest: changed.bundleDigest });
    f.approve(confirmation, { verifierAttestations: [attest] });
    assert.throws(() => f.apply(confirmation), { code: 'PUBLICATION_RULE_NOT_ADOPTED' });
    assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'rules', manifest.manifestId), manifest);
  });
  await t.test('checks a domestic dual appointment against the entered events of that person', () => {
    const entry = randomUUID();
    const duty = randomUUID();
    const request = f.cmd('RegisterOfficialAppointment');
    const candidate = request.payload.appointment;
    Object.assign(candidate, {
      appointmentId: randomUUID(),
      personId: randomUUID(),
      basis: [document],
      scope: { ...f.scope, coverage: 'EVENTS', eventIds: [duty, entry] },
    });
    request.targetId = candidate.appointmentId;
    const snapshot = {
      meetId: f.meet,
      personId: candidate.personId,
      enteredEventIds: [entry],
      asOf: new Date(now).toISOString(),
    };
    function retainedSnapshot(bytes, scope = f.scope) {
      const upload = {
        ...f.doc,
        uploadId: randomUUID(),
        scope,
        expectedSize: String(bytes.length),
        expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      };
      f.blobs.begin(f.workspace, f.registrar.principalId, upload, '2026-06-02T12:00:00Z');
      f.blobs.put(f.workspace, f.registrar.principalId, upload.uploadId, 0, bytes.length, bytes);
      f.blobs.complete(f.workspace, f.registrar.principalId, upload);
      return upload.expectedDigest;
    }
    function reviewOf(entrySnapshotDigest) {
      return {
        domesticAthleteReview: {
          manifestId: manifest.manifestId,
          manifestRevision: manifest.revision,
          ruleRef: document,
          entrySnapshotDigest,
        },
        compatibilityEvidenceRefs: [{ kind: 'SOURCE_SNAPSHOT', digest: entrySnapshotDigest }],
      };
    }
    const approval = reviewOf(retainedSnapshot(Buffer.from(JSON.stringify(snapshot, null, 2))));
    const { domesticAthleteReview } = approval;
    f.approve(request, approval);
    assert.throws(() => f.apply(request), { code: 'ATHLETE_DUTY_EVENTS_OVERLAP' });
    assert.throws(() => f.registry.get(f.workspace, f.registrar, 'appointments', candidate.appointmentId), {
      status: 404,
    });
    candidate.scope.eventIds = [duty];
    const pin = f.approve(request, approval);
    function refused(change, code) {
      assert.throws(() => f.apply(request, { ...f.registrar, authorityApprovals: [{ ...pin, ...change }] }), { code });
    }
    assert.throws(() => f.apply({ ...request, targetId: randomUUID() }), { code: 'APPOINTMENT_ID_MISMATCH' });
    for (const [changedSnapshot, code] of [
      [{ ...snapshot, meetId: randomUUID() }, 'ENTRY_SNAPSHOT_MISMATCH'],
      [{ ...snapshot, asOf: '2027-01-01T00:00:00Z' }, 'ENTRY_SNAPSHOT_MISMATCH'],
      [{ ...snapshot, asOf: '2026-06-01T12:00:00.0001Z' }, 'ENTRY_SNAPSHOT_MISMATCH'],
      [{ ...snapshot, enteredEventIds: [] }, 'INVALID_RECORD'],
      [{ ...snapshot, enteredEventIds: [entry, entry] }, 'INVALID_RECORD'],
    ])
      refused(reviewOf(retainedSnapshot(Buffer.from(JSON.stringify(changedSnapshot)))), code);
    refused(reviewOf(retainedSnapshot(Buffer.from('private handwritten record'))), 'INVALID_ENTRY_SNAPSHOT');
    refused(reviewOf(retainedSnapshot(Buffer.from(JSON.stringify(snapshot)), candidate.scope)), 'NOT_FOUND');
    refused({ compatibilityEvidenceRefs: f.refs }, 'ENTRY_SNAPSHOT_REQUIRED');
    refused(
      { domesticAthleteReview: { ...domesticAthleteReview, manifestRevision: '0' } },
      'ATHLETE_REVIEW_RULE_NOT_ADOPTED',
    );
    refused(
      { domesticAthleteReview: { ...domesticAthleteReview, ruleRef: { ...document, clause: 'Unapproved clause' } } },
      'ATHLETE_REVIEW_RULE_NOT_ADOPTED',
    );
    assert.equal(f.apply(request).id, candidate.appointmentId);
    const receipt = f.registry.athleteReview(f.workspace, f.registrar, candidate.appointmentId, candidate.generation);
    assert.deepEqual(receipt.review, domesticAthleteReview);
    assert.equal(receipt.verifiedByPersonId, pin.verifiedByPersonId);
    assert.deepEqual(receipt.dutyScope, candidate.scope);
    assert.equal(receipt.personId, candidate.personId);
    const generic = { ...pin };
    delete generic.domesticAthleteReview;
    assert.throws(() => f.apply(request, { ...f.registrar, authorityApprovals: [generic] }), {
      code: 'ATHLETE_REVIEW_ALREADY_RECORDED',
    });
    const other = { ...f.registrar, principalId: randomUUID() };
    assert.throws(() => f.registry.athleteReview(f.workspace, other, candidate.appointmentId, candidate.generation), {
      status: 404,
    });
  });
  await t.test('a newer international document and draft procedure do not replace the adopted domestic edition', () => {
    const bytes = Buffer.from('Synthetic later international bulletin for the filing desk');
    const newer = {
      ...f.doc,
      uploadId: randomUUID(),
      expectedSize: String(bytes.length),
      expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    };
    f.blobs.begin(f.workspace, f.registrar.principalId, newer, '2026-06-02T12:00:00Z');
    f.blobs.put(f.workspace, f.registrar.principalId, newer.uploadId, 0, bytes.length, bytes);
    f.blobs.complete(f.workspace, f.registrar.principalId, newer);
    const changeProgram = structuredClone(rule);
    changeProgram.payload.expectedManifestRevision = '1';
    Object.assign(changeProgram.payload.manifest, { revision: '2', calculationBundleDigest: newer.expectedDigest });
    const pin = f.approve(changeProgram, { verifierAttestations: [attest] });
    assert.throws(() => f.apply(changeProgram), { code: 'RULE_CHANGE_REVIEW_REQUIRED' });
    const review = {
      previousManifestDigest: authorityPayloadDigest(manifest),
      proposedManifestDigest: authorityPayloadDigest(changeProgram.payload.manifest),
      impact: 'Pending cases retain the original filing procedure.',
      evidenceRef: { kind: 'DOCUMENT', digest: newer.expectedDigest },
    };
    pin.verifierAttestations = [{ ...attest, ruleChangeReview: review }];
    assert.throws(() => f.apply(changeProgram), { code: 'RULE_CHANGE_REVIEW_REQUIRED' });
    pin.verifierAttestations = [
      {
        ...attest,
        evidenceRefs: [...attest.evidenceRefs, review.evidenceRef],
        ruleChangeReview: { ...review, proposedManifestDigest: review.previousManifestDigest },
      },
    ];
    assert.throws(() => f.apply(changeProgram), { code: 'RULE_CHANGE_REVIEW_REQUIRED' });
    assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'rules', manifest.manifestId), manifest);
    const ref = {
      ...document,
      documentDigest: newer.expectedDigest,
      edition: 'Synthetic later international edition',
      verification: 'TEXT_VERIFIED',
    };
    const draft = structuredClone(registration);
    Object.assign(draft.payload.policy, { policyRevision: '1', ruleRefs: [ref] });
    f.approve(draft);
    f.apply(draft);
    const proposal = structuredClone(procedure);
    const newerBundle = proposal.payload.bundle;
    newerBundle.revision = '1';
    newerBundle.noticePolicies[0].ruleRefs = [ref];
    newerBundle.appealPolicies[0].finalityRuleRefs = [ref];
    seal(newerBundle);
    f.approve(proposal);
    f.apply(proposal);
    assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'procedure-bundles', bundle.bundleId), newerBundle);
    assert.deepEqual(f.registry.resolvePolicy(f.workspace, f.meet, policy.policyId), { manifest, policy, bundle });
    const change = structuredClone(rule);
    change.payload.expectedManifestRevision = '1';
    Object.assign(change.payload.manifest, { revision: '2', procedureBundleDigest: newerBundle.bundleDigest });
    f.approve(change, { verifierAttestations: [attest] });
    assert.throws(() => f.apply(change), { code: 'RULE_REFERENCES_INCOMPLETE' });
    assert.deepEqual(f.registry.get(f.workspace, f.registrar, 'rules', manifest.manifestId), manifest);
  });
  const next = structuredClone(rule);
  next.payload.manifest.revision = '2';
  f.approve(next, { verifierAttestations: [attest] });
  assert.throws(() => f.apply(next), { code: 'MANIFEST_VERSION_CONFLICT' });
  next.payload.expectedManifestRevision = '1';
  const successor = { ...f.registrar, principalId: randomUUID(), authorityApprovals: [] };
  const bytes = Buffer.from('Synthetic local verification evidence');
  const successorDoc = { ...f.doc, uploadId: randomUUID() };
  f.blobs.begin(f.workspace, successor.principalId, successorDoc, '2026-06-02T12:00:00Z');
  f.blobs.put(f.workspace, successor.principalId, successorDoc.uploadId, 0, bytes.length, bytes);
  f.blobs.complete(f.workspace, successor.principalId, successorDoc);
  const authorizeSuccessor = (c) =>
    successor.authorityApprovals.push(
      f.approve(c, { principalId: successor.principalId, verifierAttestations: [attest] }),
    );
  authorizeSuccessor(next);
  f.apply(next, successor);
  assert.throws(() => publicationBasis(), { code: 'PUBLICATION_RULE_NOT_CURRENT' });
  const current = f.registry.resolvePolicy(f.workspace, f.meet, policy.policyId);
  assert.equal(current.manifest.revision, '2');
  assert.deepEqual(current.policy, policy);
  assert.deepEqual(current.bundle, bundle);
  const read = (actor, rev) => f.registry.get(f.workspace, actor, 'rules', manifest.manifestId, rev);
  assert.equal(read(f.registrar, '1').revision, '1');
  assert.throws(() => read(f.registrar), { code: 'NOT_FOUND' });
  assert.throws(() => read(f.registrar, '2'), { code: 'NOT_FOUND' });
  assert.throws(() => read(successor, '1'), { code: 'NOT_FOUND' });
  assert.equal(read(successor).revision, '2');
  assert.deepEqual(f.registry.list(f.workspace, f.registrar, 'rules', null, 10), []);
  assert.deepEqual(f.registry.list(f.workspace, successor, 'rules', null, 10), [manifest.manifestId]);
  authorizeSuccessor(rule);
  assert.throws(() => f.apply(rule, successor), { code: 'REGISTRATION_ALREADY_RECORDED' });
});
