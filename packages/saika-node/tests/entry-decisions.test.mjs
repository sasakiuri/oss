// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID as id } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest, receiptScopeKey } from '../src/procedure-validation.mjs';
import { checkResultCases, reviewCases } from '../src/records/results/result-case-review.mjs';
import { VenueResults } from '../src/records/results/venue-results.mjs';

import { setup } from './support/deliberation.mjs';
import { alterRecord } from './support/procedure-office.mjs';
import { venueSigners } from './support/venue-signers.mjs';

for (const scenario of ['filed entry', 'absent entry', 'local owner'])
  test(`each venue must file the adjudicated version for a shared ruling (${scenario})`, (t) => {
    const missing = scenario === 'absent entry';
    const local = scenario === 'local owner' && venueSigners(t);
    const f = setup(t, { permittedEffectKinds: ['SET_ENTRY_STATUS'] }, { policy: { recipientSources: ['REPORTER'] } });
    const { scope, workspace: workspaceId, policy } = f,
      { meetId } = scope,
      scopeId = id();
    const { manifest, bundle } = f.store.resolvePolicy(workspaceId, meetId, policy.policyId);
    bundle.appealPolicies[0].automaticStay = 'NONE';
    const rule = { kind: 'RULE', id: manifest.manifestId, revision: '1', digest: digest(manifest) };
    const venues = Array.from({ length: 2 }, () => ({
      venueId: id(),
      sourceEpoch: id(),
      resultOwner: { nodeId: id(), epoch: id() },
      entryIds: [id()],
    }));
    if (local) venues[0].resultOwner = local.owner;
    const submitters = venues.map((v) => {
      const appointment = {
        ...f.appointments[0],
        appointmentId: id(),
        personId: id(),
        generation: '0',
        eligibleFunctions: ['SubmitVenueResult', 'RecordDecisionApplication'],
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2100-01-01T00:00:00Z',
      };
      f.register(appointment);
      return {
        permission: 'venue-result-submitter',
        principalId: id(),
        personId: appointment.personId,
        appointmentId: appointment.appointmentId,
        appointmentGeneration: appointment.generation,
        workspaceId,
        meetId,
        scopeId,
        scopeDigest: receiptScopeKey(scope),
        venueId: v.venueId,
        sourceEpoch: v.sourceEpoch,
        resultOwner: v.resultOwner,
      };
    });
    const store = new VenueResults(f.db, {
      blobs: f.blobs,
      config: {
        workspaceId,
        meetId,
        mode: 'ACTIVE',
        ...(local && { venueRecordKeys: local.venue }),
        venueResultRegisters: [{ scopeId, scope, venues, ruleDependencies: [rule] }],
      },
    });
    store.onSubmission = (...args) => f.store.recordEntryApplications(...args);
    f.store.venueResults = store;
    function attach(actor, bytes, mediaType) {
      const ref = {
        digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        sizeBytes: String(bytes.length),
        mediaType,
        rendererDigest: digest('test'),
      };
      const up = { uploadId: id(), expectedSize: ref.sizeBytes, expectedDigest: ref.digest, mediaType, scope };
      f.blobs.begin(workspaceId, actor.principalId, up, new Date(Date.now() + 60000).toISOString());
      f.blobs.put(workspaceId, actor.principalId, up.uploadId, 0, bytes.length, bytes);
      f.blobs.complete(workspaceId, actor.principalId, up);
      return ref;
    }
    const originals = submitters.map((actor) =>
      attach(actor, Buffer.from('Signed archived result ' + actor.venueId), 'text/plain'),
    );
    function edition(i, resultRevisionId, status, decisionApplication, issuedOrder) {
      const actor = submitters[i],
        venue = venues[i],
        page = store.page(actor, scopeId, new URLSearchParams()),
        submissionId = id();
      const head = page.rows[0],
        sourceRevision = String(BigInt(head.sourceRevision ?? '0') + 1n);
      const row = {
        entryId: venue.entryIds[0],
        resultRevisionId,
        reportedResult: status,
        qualification: { status, sourceDigest: originals[i].digest },
        ...(decisionApplication && { decisionApplication }),
        ...(issuedOrder && { issuedOrder }),
      };
      const sheet = attach(
        actor,
        Buffer.from(
          JSON.stringify({
            workspaceId,
            meetId,
            scopeId,
            venueId: venue.venueId,
            sourceEpoch: venue.sourceEpoch,
            sourceRevision,
            submissionId,
            previousSubmissionId: head.submissionId,
            registerDigest: page.registerDigest,
            entries: resultRevisionId ? [row] : [],
          }),
        ),
        'application/vnd.saika.venue-results+json',
      );
      const cmd = {
        workspaceId,
        commandId: id(),
        targetId: submissionId,
        operation: 'SubmitVenueResult',
        schemaVersion: '3.0',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        payload: {
          submissionId,
          expectedMeetRevision: page.meetRevision,
          manifest: {
            meetId,
            venueId: venue.venueId,
            entryIds: venue.entryIds,
            resultRevisionIds: resultRevisionId ? [resultRevisionId] : [],
            dependencies: [rule],
            unresolvedCaseIds: [],
            artifactRefs: [originals[i], sheet],
          },
        },
      };
      return () => store.record(actor, cmd, Buffer.from(JSON.stringify(cmd)));
    }
    const base = [missing ? null : id(), id()];
    base.forEach((version, i) => edition(i, version, 'UNINTERPRETED')());
    const targets = venues.map((v) => ({
      targetKind: 'ENTRY',
      targetId: v.entryIds[0],
      ownerNodeId: v.resultOwner.nodeId,
      ownerEpoch: v.resultOwner.epoch,
      expectedRevision: '1',
    }));
    const effects = targets.map((target, i) => ({
      effectId: id(),
      target,
      kind: 'SET_ENTRY_STATUS',
      payload: { entryId: target.targetId, status: i ? 'DSQ' : 'DNF' },
    }));
    const hearing = f.open((p) => Object.assign(p, { affectedTargets: targets, effects }));
    const ballots = f.officials.slice(0, 2).map((actor) => hearing.vote(actor, 'YES'));
    const decision = hearing.issue(hearing.close(2), ballots);
    const desk = () => f.store.caseDesk(workspaceId, f.officials[0], f.caseId).deskActions;
    const receipt = (i, status, revision, appliedRevision) => ({
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      proposalDigest: decision.proposal.proposalDigest,
      targetSetDigest: digest(targets),
      targetId: targets[i].targetId,
      ownerNodeId: targets[i].ownerNodeId,
      ownerEpoch: targets[i].ownerEpoch,
      effectId: effects[i].effectId,
      applicationRevision: revision,
      status,
      resultingRevision: appliedRevision,
      evidenceRefs: [{ kind: 'DOCUMENT', digest: originals[i].digest }],
    });
    f.register({
      ...f.appointments[0],
      generation: String(BigInt(f.appointments[0].generation) + 1n),
      eligibleFunctions: ['RecordDecisionApplication', 'ConfirmDecisionApplication'],
    });
    const confirm = (receiptIds, targetSetDigest = digest(targets)) =>
      f.apply('ConfirmDecisionApplication', {
        decisionId: decision.decisionId,
        decisionRevision: '1',
        targetSetDigest,
        receiptIds,
      });
    const reports = () => f.store.list(workspaceId, f.officials[0], 'application-receipts', null, 32);
    const cut = () => reviewCases({ db: f.db, entries: f.entries, venueResults: store }, workspaceId, scope);
    const resultA = id(),
      resultB = id();
    if (local) {
      const report = receipt(0, 'APPLIED', '1', '2');
      const order = {
        workspaceId,
        meetId,
        decisionId: decision.decisionId,
        decisionRevision: '1',
        proposalDigest: decision.proposal.proposalDigest,
        targetSetDigest: digest(targets),
        expectedRevision: '1',
        status: 'DNF',
        input: {
          effectId: report.effectId,
          entryId: targets[0].targetId,
          scopeId,
          venueId: venues[0].venueId,
          sourceEpoch: venues[0].sourceEpoch,
          resultOwner: local.owner,
          submissionId: store.page(submitters[0], scopeId, new URLSearchParams()).rows[0].submissionId,
          resultRevisionId: base[0],
          ruleManifestDigest: rule.digest,
        },
      };
      const signed = local.issuer.issue(order);
      const count = () => f.db.prepare('SELECT COUNT(*) AS n FROM venue_entry_applications').get().n;
      const revision = store.revision();
      for (const [instruction, code] of [
        [{ ...signed, status: 'DSQ' }, 'VENUE_RECORD_SIGNATURE_INVALID'],
        [local.issuer.issue({ ...order, expectedRevision: '2' }), 'TARGET_REVISION_STALE'],
        [local.issuer.issue({ ...order, decisionRevision: '2' }), 'ENTRY_ORDER_LINEAGE_INVALID'],
        [local.issuer.issue({ ...order, status: 'DSQ' }), 'ENTRY_OUTCOME_MISMATCH'],
      ]) {
        assert.throws(edition(0, resultA, 'DNF', report, instruction), { code });
        assert.equal(store.revision(), revision);
        assert.equal(count(), 0);
      }
      const submit = edition(0, resultA, 'DNF', report, signed);
      submit();
      submit();
      assert.equal(count(), 1);
      assert.deepEqual(reports(), []);
      return;
    }
    assert.throws(() => edition(0, resultA, 'DNF', receipt(1, 'APPLIED', '1', '2'))(), {
      code: 'ENTRY_APPLICATION_MISMATCH',
    });
    assert.throws(() => edition(0, resultA, 'DSQ', receipt(0, 'APPLIED', '1', '2'))(), {
      code: 'ENTRY_OUTCOME_MISMATCH',
    });
    // Each entry starts at revision one, independently of the other effects.
    assert.throws(edition(0, resultA, 'DNF', receipt(0, 'APPLIED', '2', '2')), {
      code: 'APPLICATION_REVISION_STALE',
    });
    const appliedA = edition(0, resultA, 'DNF', receipt(0, 'APPLIED', '1', '2'));
    appliedA();
    assert.equal(desk().decisionEffectStatus, 'PARTIALLY_APPLIED');
    assert.deepEqual(desk().entryApplicationReview, { pendingEntryIds: [targets[1].targetId], changedEntryIds: [] });
    const stored = edition(1, base[1], 'UNINTERPRETED', receipt(1, 'STORED', '1', null));
    stored();
    stored();
    assert.equal(cut().applicationPending, '1');
    assert.throws(() => checkResultCases({ purpose: 'FINAL_RESULTS', caseReview: cut() }), {
      code: 'RESULT_CASE_REVIEW_PENDING',
    });
    assert.throws(() => confirm(reports()), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
    assert.throws(edition(1, resultB, 'DSQ', receipt(1, 'APPLIED', '3', '3')), {
      code: 'APPLICATION_REVISION_STALE',
    });
    const appliedB = edition(1, resultB, 'DSQ', receipt(1, 'APPLIED', '2', '3'));
    appliedB();
    const applied = reports().filter(
      (r) => f.store.get(workspaceId, f.officials[0], 'application-receipts', r).status === 'APPLIED',
    );
    assert.equal(applied.length, 2);
    confirm(applied);
    confirm(applied);
    assert.equal(cut().applicationPending, '0');
    edition(0, id(), 'DNS')();
    assert.equal(cut().applicationPending, '1');
    assert.throws(() => confirm(applied), { code: 'APPLICATION_HEAD_STALE' });
    assert.deepEqual(desk().entryApplicationReview, { pendingEntryIds: [], changedEntryIds: [targets[0].targetId] });
    assert.throws(() => edition(0, resultA, 'DNF', receipt(0, 'APPLIED', '1', '2'))(), {
      code: 'APPLICATION_RECEIPT_CONFLICT',
    });
    // Repeating an old result version in a later return cannot reinstate the earlier confirmation.
    edition(0, resultA, 'DNF')();
    assert.equal(cut().applicationPending, '1');

    // A decision whose outbox holds entry inputs is applied by the entry application. It refuses a reported
    // application (venues report them with their submissions) before the target set, and checks neither the procedure
    // owner (this ledger records none) nor an owner binding (the official has none). A confirmation checks the target
    // set before the case head (above).
    const report = (changes = {}) =>
      f.apply('RecordDecisionApplication', { receipt: { ...receipt(0, 'APPLIED', '9', '9'), ...changes } });
    assert.throws(() => report({ targetSetDigest: digest('other targets') }), { code: 'VENUE_SUBMISSION_REQUIRED' });
    assert.throws(() => confirm(applied, digest('other targets')), { code: 'TARGET_SET_MISMATCH' });
    // An outbox that names only one effect (stored as a later version to reach the check) fails the entry check,
    // after the decision revision.
    alterRecord(f.db, workspaceId, 'decision-outbox', decision.decisionId, (outbox) => ({
      ...outbox,
      effects: outbox.effects.slice(1),
    }));
    assert.throws(() => report({ decisionRevision: '2' }), { code: 'DECISION_NOT_CURRENT' });
    assert.throws(() => report(), { code: 'EFFECT_UNAVAILABLE' });
    assert.throws(() => confirm(applied, digest('other targets')), { code: 'EFFECT_UNAVAILABLE' });
  });
