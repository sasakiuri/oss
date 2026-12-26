// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID as id, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { AuthorityRegistry } from '../../src/authority-registry.mjs';
import { migrateLedger } from '../../src/ledger/schema.mjs';
import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';
import { CaseEntries } from '../../src/records/cases/case-entries.mjs';
import { CaseStore } from '../../src/records/cases/case-store.mjs';
import { BlobStore } from '../../src/records/evidence/blob-store.mjs';
import { DeliberationStore } from '../../src/records/procedures/deliberation.mjs';
import { validateRecord } from '../../src/wire.mjs';

export const sample = (op) => structuredClone(fixtures.find((row) => row.operation === op).value.payload);
const allFunctions = [
  'RouteCase',
  'ReferToExternalAuthority',
  'CloseProcedureCase',
  'LinkCases',
  'FreezeCaseRecord',
  'ConstitutePanel',
  'ReplacePanelMember',
  'DraftDecision',
  'OpenDeliberation',
  'RecordBallot',
  'CloseBallot',
  'RecordCastingVote',
  'IssueDecision',
  'RecordConflictDeclaration',
  'ResolveConflictDeclaration',
];
export const fixtureTime = Date.parse('2026-12-01T00:00:00Z');
export function setup(t, overrides = {}, noticeOptions = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  migrateLedger(db);
  const cases = new CaseStore(db),
    blobs = new BlobStore(db),
    entries = new CaseEntries(db, { cases, blobs });
  new AuthorityRegistry(db, { blobs });
  const workspace = id(),
    ownerNodeId = id(),
    ownerEpoch = id();
  const receipt = sample('RecordCaseReceipt');
  const { scope, caseId } = receipt;
  receipt.caseKind = 'GENERAL_PROTEST';
  Object.assign(receipt, noticeOptions.receipt);
  const clerk = { workspaceId: workspace, meetId: scope.meetId, permission: 'case-clerk', principalId: id() };
  cases.receive(workspace, clerk, receipt);
  const policy = {
    ...sample('RegisterAuthorityPolicy').policy,
    decisionKind: receipt.caseKind,
    scope,
    authorityRoles: ['COMPETITION_JURY'],
    method: 'PANEL',
    minimumDistinctMembers: 2,
    quorumRequired: 2,
    requiredSeats: [],
    majorityBasis: 'VALID_VOTES',
    permittedEffectKinds: ['REFERRAL_ONLY'],
    tiePolicy: 'RULE_AUTHORIZED_CHAIR_VOTE',
    ballotReplacement: 'BEFORE_CLOSE',
    ...overrides,
  };
  const bundle = {
    scope,
    noticePolicies: [
      {
        policyId: policy.noticePolicyId,
        purpose: 'DECISION_SERVICE',
        allowedChannels: ['PERSONAL_DELIVERY'],
        deadlinePolicyId: null,
        ...noticeOptions.policy,
      },
    ],
    deadlinePolicies: noticeOptions.deadlines ?? [],
    appealPolicies: [{ policyId: policy.appealPolicyId }],
  };
  const manifest = {
    scope,
    manifestId: policy.eventRuleManifestId,
    activation: 'VERIFIED_FOR_EVENT',
    authorityPolicyPins: [
      { policyId: policy.policyId, policyRevision: policy.policyRevision, policyDigest: digest(policy) },
    ],
  };
  const store = new DeliberationStore(db, {
    entries,
    blobs,
    ownerNodeId,
    ownerEpoch,
    clock: () => fixtureTime,
    resolvePolicy: (w, m, p) => {
      assert.deepEqual([w, m, p], [workspace, scope.meetId, policy.policyId]);
      return { manifest, policy, bundle };
    },
  });
  const officials = Array.from({ length: 3 }, () => ({
    workspaceId: workspace,
    meetId: scope.meetId,
    permission: 'procedure-official',
    caseIds: [caseId],
    principalId: id(),
    personId: id(),
  }));
  const appointments = officials.map((o) => ({
    ...sample('RegisterOfficialAppointment').appointment,
    appointmentId: id(),
    scope,
    personId: o.personId,
    role: 'COMPETITION_JURY',
    eligibleFunctions: allFunctions,
  }));
  function register(a) {
    db.prepare('INSERT INTO authority_registry VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      workspace,
      scope.meetId,
      'appointments',
      a.appointmentId,
      BigInt(a.generation),
      id(),
      id(),
      'RegisterOfficialAppointment',
      digest(a),
      new Date(fixtureTime).toISOString(),
      '{}',
      JSON.stringify(a),
      Buffer.from('{}'),
    );
  }
  for (const a of appointments) register(a);
  const bytes = Buffer.from('Synthetic signed panel attendance and review');
  const evidence = { kind: 'SIGNED_MINUTES', digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
  const doc = {
    uploadId: id(),
    expectedDigest: evidence.digest,
    expectedSize: String(bytes.length),
    mediaType: 'text/plain',
    scope,
  };
  const expires = new Date(Date.now() + 86400000).toISOString();
  for (const actor of officials) {
    doc.uploadId = id();
    blobs.begin(workspace, actor.principalId, doc, expires);
    blobs.put(workspace, actor.principalId, doc.uploadId, 0, bytes.length, bytes);
    blobs.complete(workspace, actor.principalId, doc);
  }
  function apply(op, payload, who = officials[0]) {
    const cmd = {
      schemaVersion: '3.0',
      commandId: id(),
      workspaceId: workspace,
      targetId: caseId,
      expiresAt: expires,
      operation: op,
      payload,
    };
    return store.apply(workspace, who, cmd, Buffer.from(JSON.stringify(cmd, null, 2)));
  }
  const get = (ref, who = officials[0]) => validateRecord(ref.schemaId, store.get(workspace, who, ref.kind, ref.id));
  function route() {
    return get(
      apply('RouteCase', {
        caseId,
        expectedCaseRevision: '1',
        policyId: policy.policyId,
        bodyId: null,
        routeReason: 'Documented event jurisdiction',
        admissibility: 'ADMISSIBLE',
      }),
    );
  }
  function freeze() {
    const current = entries.getCase(workspace, clerk, caseId);
    return get(
      apply('FreezeCaseRecord', {
        caseId,
        expectedCaseRevision: current.caseRevision,
        scope,
        evidenceIds: [],
        partySubmissionIds: [],
      }),
    );
  }
  function panel(cut) {
    const members = appointments.slice(0, 2);
    const data = {
      caseId,
      panelId: id(),
      panelRevision: '1',
      policyRevision: policy.policyRevision,
      procedurePolicyId: policy.policyId,
      memberAppointmentIds: members.map((a) => a.appointmentId),
      appointmentGenerations: members.map((a) => ({ appointmentId: a.appointmentId, generation: a.generation })),
      presentPersonIds: members.map((a) => a.personId),
      recusedPersonIds: [],
      conflictReviewedPersonIds: members.map((a) => a.personId),
      chairPersonId: members[0].personId,
      evidenceCutDigest: cut.cutDigest,
    };
    return get(
      apply('ConstitutePanel', { snapshot: { ...data, panelDigest: digest(data) }, constitutionEvidence: [evidence] }),
    );
  }
  function proposal(cut, edit = () => {}) {
    const current = entries.getCase(workspace, clerk, caseId);
    const target = {
      targetKind: 'PROCEDURE',
      targetId: caseId,
      ownerNodeId,
      ownerEpoch,
      expectedRevision: current.caseRevision,
    };
    const p = {
      proposalId: id(),
      caseId,
      expectedCaseRevision: current.caseRevision,
      procedurePolicyId: policy.policyId,
      ruleManifestDigest: digest(manifest),
      factsDigest: current.caseDigest,
      evidenceCutId: cut.cutId,
      evidenceCutDigest: cut.cutDigest,
      findings: 'Referral requested',
      reasoning: 'Recorded evidence and adopted rule',
      scope,
      ruleRefs: policy.ruleRefs,
      affectedTargets: [target],
      effects: [
        {
          effectId: id(),
          kind: 'REFERRAL_ONLY',
          target,
          payload: { externalAuthorityName: 'Review office', referralId: id() },
        },
      ],
      noticePolicyId: policy.noticePolicyId,
      appealPolicyId: policy.appealPolicyId,
    };
    edit(p);
    return get(apply('DraftDecision', { proposal: { ...p, proposalDigest: digest(p) } }));
  }
  function open(edit) {
    route();
    const cut = freeze(),
      p = proposal(cut, edit),
      snapshot = panel(cut);
    return convene(cut, p, snapshot);
  }
  function convene(cut, p, snapshot) {
    const key = {
      proposalId: p.proposalId,
      panelRevision: snapshot.panelRevision,
      panelId: snapshot.panelId,
      evidenceCutDigest: cut.cutDigest,
      proposalDigest: p.proposalDigest,
    };
    const d = get(
      apply('OpenDeliberation', {
        caseId,
        panelId: snapshot.panelId,
        authorityPolicyId: policy.policyId,
        evidenceCutDigest: cut.cutDigest,
        proposalId: p.proposalId,
      }),
    );
    function vote(who, choice, prior = null) {
      const ballotId = id();
      apply(
        'RecordBallot',
        {
          ballot: {
            ballotId,
            panelId: key.panelId,
            panelRevision: key.panelRevision,
            evidenceCutDigest: key.evidenceCutDigest,
            decisionProposalDigest: key.proposalDigest,
            comment: null,
            replacesBallotId: prior,
            choice,
          },
        },
        who,
      );
      return ballotId;
    }
    const close = (rev, reason, actor = officials[2]) =>
      get(
        apply(
          'CloseBallot',
          { ...key, expectedBallotRevision: String(rev), ...(reason ? { outstandingReason: reason } : {}) },
          actor,
        ),
        actor,
      );
    function issue(seal, votes, castingVoteId = null, consultationIds = []) {
      return get(
        apply(
          'IssueDecision',
          {
            proposalId: p.proposalId,
            proposalDigest: p.proposalDigest,
            expectedCaseRevision: p.expectedCaseRevision,
            expectedDecisionHeadId: null,
            authority: {
              policyId: policy.policyId,
              policyRevision: policy.policyRevision,
              appointmentIds: snapshot.memberAppointmentIds,
              panelSnapshotId: snapshot.panelId,
              ballotIds: votes,
              ballotCutId: seal.cutId,
              ballotCutDigest: seal.cutDigest,
              consultationIds,
              externalVerificationId: null,
              castingVoteId,
            },
          },
          officials[2],
        ),
        officials[2],
      );
    }
    function casting(seal, who = officials[0]) {
      const castingVoteId = id();
      apply(
        'RecordCastingVote',
        {
          castingVote: {
            castingVoteId,
            panelId: key.panelId,
            panelRevision: key.panelRevision,
            evidenceCutDigest: key.evidenceCutDigest,
            proposalDigest: key.proposalDigest,
            choice: 'YES',
            ruleBasis: policy.ruleRefs[0],
            ballotCutId: seal.cutId,
            ballotCutDigest: seal.cutDigest,
          },
        },
        who,
      );
      return castingVoteId;
    }
    return { d, cut, p, snapshot, vote, close, issue, casting };
  }
  return {
    db,
    entries,
    blobs,
    receipt,
    workspace,
    caseId,
    scope,
    clerk,
    cases,
    store,
    policy,
    officials,
    appointments,
    evidence,
    apply,
    get,
    route,
    freeze,
    panel,
    proposal,
    convene,
    open,
    register,
  };
}
