// SPDX-License-Identifier: MIT
// A records office for procedure scenarios, driven in process.
//
// `procedureOffice(t)` opens a NodeStore on a fresh ledger in a test directory and returns helpers that submit
// commands and read resources through the roles registry, as the HTTP routes do. Principals carry the terms
// of their grant (app/auth.mjs grantTerms), so owner bindings and case assignments are checked as for an
// enrolled client. A refused command is reported as the HTTP status and problem code it would return.
//
//   const office = procedureOffice(t);
//   const official = office.appoint();
//   const policy = office.policy({ permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'] });
//   office.adopt([policy]);
//   const caseId = office.file();
//   const judge = office.official(official, [caseId]);
//   const { decision } = office.decide(judge, official, caseId, policy, { effects: (target) => [...] });
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { grantTerms } from '../../src/app/auth.mjs';
import { NodeStore } from '../../src/app/node-store.mjs';
import { roleOf } from '../../src/app/roles.mjs';
import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';
import { problem } from '../../src/wire.mjs';

import { testDirectory } from './work-dir.mjs';

/** A copy of the protocol's example payload for `operation`. */
export const example = (operation) =>
  structuredClone(fixtures.find((item) => item.operation === operation).value.payload);

/** Sets `record[field]` to the digest of the other fields. */
export function seal(record, field) {
  const { [field]: _old, ...body } = record;
  record[field] = digest(body);
  return record;
}

/**
 * Stores `change(value)` of the latest version of a procedure record as its next version, as an altered ledger would
 * hold it: readers take the latest version, and a decision status keeps its revision in step with the version. The
 * rest of the row is copied. Returns a function that stores the content read here again, as the version after.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function alterRecord(db, workspace, kind, id, change) {
  const latest = () =>
    /** @type {any} */ (
      db
        .prepare(
          'SELECT case_id,version,actor,entered_at,record FROM procedure_records WHERE workspace=? AND kind=? AND id=? ORDER BY version DESC LIMIT 1',
        )
        .get(workspace, kind, id)
    );
  const original = latest();
  const store = (value) => {
    const version = BigInt(latest().version) + 1n;
    const record = value.statusRevision ? { ...value, statusRevision: String(version) } : value;
    db.prepare('INSERT INTO procedure_records VALUES (?,?,?,?,?,?,?,?)').run(
      workspace,
      original.case_id,
      kind,
      id,
      version,
      original.actor,
      original.entered_at,
      JSON.stringify(record),
    );
  };
  store(change(JSON.parse(original.record)));
  return () => store(JSON.parse(original.record));
}

/** Every procedure-official function, as eligible functions of an appointment. */
export const officialFunctions = [
  'RouteCase',
  'LinkCases',
  'ReferToExternalAuthority',
  'CloseProcedureCase',
  'FreezeCaseRecord',
  'ConstitutePanel',
  'ReplacePanelMember',
  'DraftDecision',
  'OpenDeliberation',
  'RecordBallot',
  'CloseBallot',
  'RecordCastingVote',
  'IssueDecision',
  'VerifyExternalDecision',
  'RecordConflictDeclaration',
  'ResolveConflictDeclaration',
  'RecordConsultation',
  'RecordDecisionNotice',
  'RecordDecisionApplication',
  'ConfirmDecisionApplication',
  'ConfirmAdvancement',
];

/**
 * Opens a records office with one rule document and a verifier appointment. Register policies with
 * `adopt(policies, procedures)` before routing cases; the office adopts one rule edition.
 * @param {import('node:test').TestContext} t
 * @param {{ config?: object | ((office: { scope: object, manifestId: string }) => object) }} [options]
 *   Configuration fields to add, or a function that returns them for the office's meet scope and the ID of the
 *   rule edition it adopts (scheduled runs name the edition).
 */
export function procedureOffice(t, { config: changes = {} } = {}) {
  /** @type {NodeStore | undefined} */
  let store;
  // Closes the ledger before its directory is removed.
  t.after(() => store?.close());
  const dir = testDirectory(t, 'procedures');
  const workspaceId = randomUUID(),
    meetId = randomUUID(),
    manifestId = randomUUID();
  const scope = { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const config = {
    workspaceId,
    meetId,
    profileId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    mode: 'ACTIVE',
    database: join(dir, 'ledger.db'),
    blobQuotaBytes: 16 * 1024 * 1024,
    uploadLifetimeMs: 600000,
    ...(typeof changes === 'function' ? changes({ scope, manifestId }) : changes),
  };
  store = new NodeStore(config);
  const office = /** @type {NodeStore} */ (store);
  const validFrom = new Date(Date.now() - 60000).toISOString(),
    validUntil = new Date(Date.now() + 3600000).toISOString();
  /** The office principal files, uploads and registers; officials act under it unless given their own. */
  const principalId = randomUUID();
  const approvals = [];
  const owner = { nodeId: config.nodeId, epoch: config.ownerEpoch };

  /** A principal with the terms of a grant for `permission`, as request authentication returns it. */
  function as(permission, terms = {}, principal = principalId) {
    const grant = { workspaceId, meetId, principalId: principal, permission, validFrom, validUntil, ...terms };
    return {
      ...grantTerms(grant),
      authorityApprovals: approvals,
      principalId: principal,
      workspaceId,
      meetId,
      permission,
    };
  }
  const clerk = as('case-clerk');
  const registrar = as('authority-registrar');

  function command(operation, payload, targetId = randomUUID()) {
    return {
      schemaVersion: '3.0',
      operation,
      commandId: randomUUID(),
      targetId,
      workspaceId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      payload,
    };
  }
  /** Submits a command and returns its result reference. */
  function submit(principal, operation, payload, targetId) {
    const result = office.submit(principal, Buffer.from(JSON.stringify(command(operation, payload, targetId))));
    assert.equal(result.phase, 'COMMITTED', operation);
    return result.resultRef;
  }
  /** The HTTP status and problem code of a command that must be refused. */
  function refusal(principal, operation, payload, targetId) {
    let failure;
    try {
      submit(principal, operation, payload, targetId);
    } catch (error) {
      failure = problem(error);
    }
    assert.ok(failure, operation + ' was accepted');
    return { status: failure.status, code: failure.body.code };
  }
  /** The HTTP status and problem code of a read that must be refused. */
  function readRefusal(read) {
    try {
      read();
    } catch (error) {
      const { status, body } = problem(error);
      return { status, code: body.code };
    }
    assert.fail('The read was answered');
  }
  function read(principal, kind, id, revision) {
    return roleOf(principal.permission).resources[kind].get(office, principal, id, revision);
  }
  function desk(principal, caseId) {
    return roleOf(principal.permission).resources.cases.caseDesk(office, principal, caseId);
  }

  /** Uploads `bytes` (made unique when omitted) as `mediaType` and returns its digest. */
  function upload(
    bytes = Buffer.from('Synthetic office record ' + randomUUID()),
    owner = principalId,
    mediaType = 'text/plain',
  ) {
    const submitter = as('evidence-submitter', {}, owner);
    const file = {
      uploadId: randomUUID(),
      expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      expectedSize: String(bytes.length),
    };
    submit(submitter, 'BeginBlobUpload', { ...file, mediaType, scope });
    office.blobs.put(workspaceId, owner, file.uploadId, 0, bytes.length, bytes);
    submit(submitter, 'CompleteBlobUpload', file);
    return file.expectedDigest;
  }

  const ruleDigest = upload(Buffer.from('Synthetic meet rules ' + randomUUID()));
  const refs = [{ kind: 'DOCUMENT', digest: ruleDigest }];
  const doc = {
    documentId: randomUUID(),
    documentDigest: ruleDigest,
    edition: '2026',
    clause: 'Procedure',
    applicabilityId: randomUUID(),
    verification: 'EVENT_ADOPTED',
  };
  /** An adopted clause of the meet rules. */
  const clause = (name) => ({ ...doc, clause: name });
  const authorityId = randomUUID();
  function register(operation, payload, targetId, extra = {}) {
    approvals.push({
      workspaceId,
      meetId,
      principalId,
      authorityId,
      operation,
      payloadDigest: digest(payload),
      validFrom,
      validUntil,
      verifiedByPersonId: randomUUID(),
      verificationMethod: 'Synthetic appointment and adoption check',
      evidenceRefs: refs,
      ...extra,
    });
    return submit(registrar, operation, payload, targetId);
  }
  /** Registers an appointment, by default a jury member with every procedure function. */
  function appoint(changes = {}) {
    const { appointment } = example('RegisterOfficialAppointment');
    Object.assign(
      appointment,
      {
        appointmentId: randomUUID(),
        personId: randomUUID(),
        role: 'RTS_JURY',
        scope,
        validFrom,
        validUntil,
        generation: '0',
        appointingAuthorityId: authorityId,
        basis: [doc],
        instrumentRefs: refs,
        eligibleFunctions: officialFunctions,
      },
      changes,
    );
    register('RegisterOfficialAppointment', { appointment }, appointment.appointmentId, {
      qualificationEvidenceRefs: refs,
      compatibilityEvidenceRefs: refs,
    });
    return appointment;
  }
  const verifier = appoint({ eligibleFunctions: ['ConfirmRuleManifest'] });

  const noticePolicyId = randomUUID(),
    appealPolicyId = randomUUID();
  /** An individual policy for OTHER cases, decided by one jury member, under the default notice and appeal. */
  function policy(changes = {}) {
    const { policy: value } = example('RegisterAuthorityPolicy');
    return Object.assign(
      value,
      {
        policyId: randomUUID(),
        eventRuleManifestId: manifestId,
        scope,
        decisionKind: 'OTHER',
        method: 'INDIVIDUAL',
        minimumDistinctMembers: 1,
        quorumRequired: 1,
        requiredSeats: [{ role: 'RTS_JURY', count: 1 }],
        authorityRoles: ['RTS_JURY'],
        ruleRefs: [doc],
        permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'],
        noticePolicyId,
        appealPolicyId,
      },
      changes,
    );
  }
  /** Service on the reporting party, personally delivered and without a deadline. */
  const noticePolicy = (changes = {}) => ({
    policyId: noticePolicyId,
    purpose: 'DECISION_SERVICE',
    allowedChannels: ['PERSONAL_DELIVERY'],
    recipientSources: ['REPORTER'],
    deadlinePolicyId: null,
    ruleRefs: [doc],
    ...changes,
  });
  /** A final decision: no ordinary appeal, no stay and no reconsideration. */
  const appealPolicy = (changes = {}) => ({
    policyId: appealPolicyId,
    scope,
    ordinaryAppealAllowed: false,
    standing: ['ATHLETE'],
    admissibilityAuthorityPolicyId: undefined,
    meritsAuthorityPolicyId: null,
    deadlinePolicyId: null,
    automaticStay: 'NONE',
    stayScopePolicyId: null,
    correctionAuthorityPolicyId: null,
    finalityRuleRefs: [clause('Ordinary appeal restrictions')],
    feePolicyRef: null,
    ...changes,
  });
  let manifest;
  /**
   * Registers the policies and a procedure bundle and confirms the rule edition that pins them.
   * @param {object[]} policies
   * @param {{ appealPolicies?: object[], noticePolicies?: object[], deadlinePolicies?: object[],
   *   publicationPolicies?: object[], calculationBundleDigest?: string, scoreAuthority?: string }} [procedures]
   *   Defaults: `noticePolicy()` and `appealPolicy()`. An appeal policy without an admissibility authority gets the
   *   first policy. The rule edition names the rule document as its calculation bundle unless
   *   `calculationBundleDigest` names another upload of the office principal, and keeps the example's score
   *   authority unless `scoreAuthority` is given.
   */
  function adopt(
    policies,
    {
      appealPolicies = [appealPolicy()],
      noticePolicies = [noticePolicy()],
      deadlinePolicies = [],
      publicationPolicies = [],
      calculationBundleDigest = ruleDigest,
      scoreAuthority,
    } = {},
  ) {
    for (const item of policies)
      register('RegisterAuthorityPolicy', { policy: item, approvalEvidence: refs }, item.policyId);
    const { bundle } = example('RegisterProcedureBundle');
    Object.assign(bundle, {
      bundleId: randomUUID(),
      scope,
      deadlinePolicies,
      appealPolicies: appealPolicies.map((appeal) => ({
        ...appeal,
        admissibilityAuthorityPolicyId: appeal.admissibilityAuthorityPolicyId ?? policies[0].policyId,
      })),
      noticePolicies,
      publicationPolicies,
    });
    seal(bundle, 'bundleDigest');
    register('RegisterProcedureBundle', { bundle, authorityEvidence: refs }, bundle.bundleId);
    const { manifest: edition } = example('ConfirmRuleManifest');
    Object.assign(edition, {
      manifestId,
      scope,
      jurisdiction: 'LOCAL_NON_OFFICIAL',
      revision: '1',
      activation: 'VERIFIED_FOR_EVENT',
      documents: [doc],
      adoptionEvidence: [
        {
          documentId: doc.documentId,
          printing: 'One',
          effectiveDate: validFrom.slice(0, 10),
          adoptionReference: 'Synthetic meet resolution',
          corrigenda: 'None',
          variations: 'None',
          participantCategory: 'All participants',
        },
      ],
      authorityPolicyPins: policies
        .map((item) => ({ policyId: item.policyId, policyRevision: item.policyRevision, policyDigest: digest(item) }))
        .sort((a, b) => (a.policyId < b.policyId ? -1 : 1)),
      procedureBundleDigest: bundle.bundleDigest,
      calculationBundleDigest,
      ...(scoreAuthority && { scoreAuthority }),
      verifiedByAppointmentIds: [verifier.appointmentId],
    });
    register('ConfirmRuleManifest', { manifest: edition, expectedManifestRevision: '0' }, manifestId, {
      verifierAttestations: [
        {
          appointmentId: verifier.appointmentId,
          personId: verifier.personId,
          generation: verifier.generation,
          evidenceRefs: refs,
        },
      ],
    });
    manifest = edition;
    return { manifest, bundle };
  }

  /** Files a case receipt and returns its ID. */
  function file(changes = {}) {
    const receipt = example('RecordCaseReceipt');
    Object.assign(receipt, { caseId: randomUUID(), caseKind: 'OTHER', scope, evidenceRefs: refs }, changes);
    submit(clerk, 'RecordCaseReceipt', receipt, receipt.caseId);
    return receipt.caseId;
  }
  /** Files an appeal against a decision and returns the appeal case ID. */
  function fileAppeal(targetDecisionId, changes = {}) {
    const appeal = example('RecordAppealReceipt');
    Object.assign(
      appeal,
      { caseId: randomUUID(), targetDecisionId, scope, evidenceRefs: refs, grounds: 'Review the decision.' },
      changes,
    );
    submit(clerk, 'RecordAppealReceipt', appeal, appeal.caseId);
    return appeal.caseId;
  }
  /** A procedure official acting under `appointment` on the assigned cases, with optional owner bindings. */
  function official(appointment, caseIds, terms = {}) {
    return as('procedure-official', { personId: appointment.personId, caseIds, ...terms });
  }
  const caseOf = (caseId) => read(clerk, 'cases', caseId);

  function route(actor, caseId, policyId, changes = {}) {
    submit(
      actor,
      'RouteCase',
      {
        caseId,
        expectedCaseRevision: caseOf(caseId).caseRevision,
        policyId,
        bodyId: null,
        routeReason: 'Documented event jurisdiction',
        admissibility: 'ADMISSIBLE',
        ...changes,
      },
      caseId,
    );
    return caseOf(caseId);
  }
  function freeze(actor, caseId, changes = {}) {
    const ref = submit(
      actor,
      'FreezeCaseRecord',
      {
        caseId,
        expectedCaseRevision: caseOf(caseId).caseRevision,
        scope,
        evidenceIds: [],
        partySubmissionIds: [],
        ...changes,
      },
      caseId,
    );
    return read(actor, 'evidence-cuts', ref.id);
  }
  /** The local procedure target of a case at its current revision. */
  function caseTarget(caseId) {
    return {
      targetKind: 'PROCEDURE',
      targetId: caseId,
      ownerNodeId: config.nodeId,
      ownerEpoch: config.ownerEpoch,
      expectedRevision: caseOf(caseId).caseRevision,
    };
  }
  /** A manual outcome on `target` with evidence of the official's principal. */
  function manualEffect(target, payload = {}) {
    return {
      effectId: randomUUID(),
      kind: 'MANUAL_OUTCOME_ONLY',
      target,
      payload: {
        description: 'Record the ruling in the office file.',
        evidenceRefs: refs,
        automaticApplication: false,
        ...payload,
      },
    };
  }
  /**
   * Schema-valid paper extensions of a manual outcome that name nothing filed with any case, for drafts refused
   * before the papers are read: a roster change, a timetable review, a postponement, a copy delivery change and a
   * hall return.
   */
  function unfiledPapers() {
    const unfiled = () => 'sha256:' + createHash('sha256').update(randomUUID()).digest('hex');
    const schedule = { scheduleProposalId: randomUUID(), requestDocumentDigest: unfiled() };
    return {
      officeRosterChange: {
        requestId: randomUUID(),
        documentDigest: unfiled(),
        eventId: randomUUID(),
        teamId: 'Team North',
        baseRevision: '1',
        resultingRevision: '2',
        disposition: 'APPROVE_PROSPECTIVE_CHANGE',
      },
      officeTimetableReview: {
        ...schedule,
        minutesDigest: unfiled(),
        expectedScheduleRevision: '0',
        subject: 'DOCUMENT_INTAKE',
        requestKind: 'ORDINARY',
        disposition: 'APPROVE_PAPER_REVISION',
        affectedRecipientRefs: [randomUUID()],
      },
      officePostponement: {
        ...schedule,
        expectedScheduleRevision: '0',
        revisedScheduleRevision: '1',
        previousTimetableDigest: unfiled(),
        disruptionEvidenceDigest: unfiled(),
        revisedTimetableDigest: unfiled(),
        postponedUntil: null,
        affectedRecipientRefs: [randomUUID()],
      },
      officeCopyDelivery: {
        fromDesk: 'Main records office',
        toDesk: 'Archive counter',
        ruleRef: doc,
        validFrom,
        validUntil,
        impact: 'The reporting party collects the duplicate at the archive counter.',
        recheckCondition: 'Recheck if the archive counter closes early.',
        changeDigest: unfiled(),
      },
      officeHallReturn: { bookingDigest: unfiled(), resourceId: randomUUID() },
    };
  }
  /**
   * A sealed proposal on a frozen case. `effects` defaults to one manual outcome on the case; `changes` replaces
   * proposal fields (applied before sealing).
   */
  function proposal(caseId, cut, decidingPolicy, changes = {}) {
    const current = caseOf(caseId);
    const target = caseTarget(caseId);
    const value = {
      proposalId: randomUUID(),
      caseId,
      expectedCaseRevision: current.caseRevision,
      procedurePolicyId: decidingPolicy.policyId,
      ruleManifestDigest: digest(manifest),
      factsDigest: current.caseDigest,
      evidenceCutId: cut.cutId,
      evidenceCutDigest: cut.cutDigest,
      findings: 'The filed record supports the ruling.',
      reasoning: 'The adopted clause applies to the recorded facts.',
      ruleRefs: [doc],
      scope: current.scope,
      affectedTargets: [target],
      effects: [manualEffect(target)],
      noticePolicyId: decidingPolicy.noticePolicyId,
      appealPolicyId: decidingPolicy.appealPolicyId,
      ...changes,
    };
    return seal(value, 'proposalDigest');
  }
  function draft(actor, value) {
    submit(actor, 'DraftDecision', { proposal: value }, value.caseId);
    return value;
  }
  /** IssueDecision for an individual decision by `appointment`. */
  function issuePayload(value, decidingPolicy, appointment, changes = {}) {
    const current = caseOf(value.caseId);
    return {
      proposalId: value.proposalId,
      proposalDigest: value.proposalDigest,
      expectedCaseRevision: value.expectedCaseRevision,
      expectedDecisionHeadId: current.decisionHeadId,
      authority: {
        policyId: decidingPolicy.policyId,
        policyRevision: decidingPolicy.policyRevision,
        appointmentIds: [appointment.appointmentId],
        individualAppointmentGeneration: appointment.generation,
        panelSnapshotId: null,
        ballotIds: [],
        castingVoteId: null,
        consultationIds: [],
        externalVerificationId: null,
      },
      ...changes,
    };
  }
  function issue(actor, value, decidingPolicy, appointment) {
    const ref = submit(actor, 'IssueDecision', issuePayload(value, decidingPolicy, appointment), value.caseId);
    return read(actor, 'decisions', ref.id);
  }
  /**
   * Routes, freezes, drafts and issues an individual decision. `changes.effects` may be a function of the case
   * target. Returns the decision, its proposal and the evidence cut.
   */
  function decide(actor, appointment, caseId, decidingPolicy, { route: routing = {}, ...changes } = {}) {
    if (caseOf(caseId).lifecycle === 'OPEN') route(actor, caseId, decidingPolicy.policyId, routing);
    const cut = freeze(actor, caseId);
    if (typeof changes.effects === 'function') changes.effects = changes.effects(caseTarget(caseId));
    const value = draft(actor, proposal(caseId, cut, decidingPolicy, changes));
    return { decision: issue(actor, value, decidingPolicy, appointment), proposal: value, cut };
  }

  /** An application receipt for one effect of a decision. */
  function applicationReceipt(decision, effect, changes = {}) {
    return {
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      proposalDigest: decision.proposal.proposalDigest,
      targetSetDigest: digest(decision.proposal.affectedTargets),
      effectId: effect.effectId,
      targetId: effect.target.targetId,
      ownerNodeId: effect.target.ownerNodeId,
      ownerEpoch: effect.target.ownerEpoch,
      applicationRevision: '1',
      resultingRevision: null,
      status: 'APPLIED',
      evidenceRefs: refs,
      ...changes,
    };
  }
  /** An attested application of a manual outcome on the decided case at its current revision. */
  function manualReceipt(actor, decision, effect, changes = {}) {
    return applicationReceipt(decision, effect, {
      resultingRevision: caseOf(decision.proposal.caseId).caseRevision,
      manualReconciliation: {
        personId: actor.personId,
        observedAt: new Date().toISOString(),
        statement: 'I checked the office file against the signed ruling.',
      },
      ...changes,
    });
  }
  function applyManual(actor, decision, effect, changes = {}) {
    const receipt = manualReceipt(actor, decision, effect, changes);
    return submit(actor, 'RecordDecisionApplication', { receipt }, decision.proposal.caseId);
  }
  function confirmPayload(decision, receiptIds) {
    return {
      decisionId: decision.decisionId,
      decisionRevision: decision.decisionRevision,
      targetSetDigest: digest(decision.proposal.affectedTargets),
      receiptIds,
    };
  }
  function confirm(actor, decision, receiptIds) {
    return submit(actor, 'ConfirmDecisionApplication', confirmPayload(decision, receiptIds), decision.proposal.caseId);
  }
  /** Records personal delivery of the decision to the reporting party (dispatch, then receipt). */
  function serve(actor, appointment, decision) {
    const caseId = decision.proposal.caseId;
    const recipient = caseOf(caseId).reportedByRef;
    const proof = upload();
    const at = new Date().toISOString();
    const notice = example('RecordDecisionNotice').notice;
    Object.assign(notice, {
      noticeId: randomUUID(),
      caseId,
      decisionId: decision.decisionId,
      servedContentDigest: digest(decision),
      recipientRefs: [recipient],
      channel: 'PERSONAL_DELIVERY',
      fact: {
        occurredAt: at,
        recordedAt: at,
        uncertaintyMs: null,
        basis: 'OFFICIAL_ATTESTATION',
        evidenceRefs: [{ kind: 'NOTICE_PROOF', digest: proof }],
      },
    });
    Object.assign(notice.service, {
      event: 'DISPATCHED',
      decisionRevision: decision.decisionRevision,
      decisionDigest: digest(decision),
      recordingAppointmentId: appointment.appointmentId,
      appointmentGeneration: appointment.generation,
    });
    submit(actor, 'RecordDecisionNotice', { notice }, caseId);
    const received = {
      ...notice,
      noticeId: randomUUID(),
      service: { ...notice.service, event: 'RECEIVED', sourceNoticeId: notice.noticeId, receivedByRef: recipient },
    };
    submit(actor, 'RecordDecisionNotice', { notice: received }, caseId);
    return [notice.noticeId, received.noticeId];
  }
  /** CloseProcedureCase with the decided closure the desk offers, or the given fields. */
  function closePayload(actor, caseId, changes = {}) {
    const current = caseOf(caseId);
    const { deskActions } = desk(actor, caseId);
    return {
      caseId,
      expectedCaseRevision: current.caseRevision,
      closure: 'RESOLVED',
      decisionId: current.decisionHeadId,
      noticeIds: deskActions.noticeIds,
      applicationBarrierId: current.decisionHeadId,
      reason: 'The ruling was applied and served.',
      ...changes,
    };
  }

  return {
    store: office,
    config,
    scope,
    refs,
    doc,
    clause,
    owner,
    as,
    clerk,
    registrar,
    command,
    submit,
    refusal,
    readRefusal,
    read,
    desk,
    upload,
    register,
    appoint,
    policy,
    noticePolicy,
    appealPolicy,
    adopt,
    get manifest() {
      return manifest;
    },
    file,
    fileAppeal,
    official,
    caseOf,
    route,
    freeze,
    caseTarget,
    manualEffect,
    unfiledPapers,
    proposal,
    draft,
    issuePayload,
    issue,
    decide,
    applicationReceipt,
    manualReceipt,
    applyManual,
    confirmPayload,
    confirm,
    serve,
    closePayload,
  };
}
