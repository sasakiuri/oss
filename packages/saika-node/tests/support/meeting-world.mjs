// SPDX-License-Identifier: MIT
// @ts-check
// A prepared meet for HTTP scenarios that need adopted rules and appointed officials but no earlier
// procedure. It registers them directly through commands instead of running a referral hearing first.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { authorityPayloadDigest as digest } from '../../src/procedure-validation.mjs';

/** @param {string} operation */
const example = (operation) =>
  structuredClone(/** @type {any} */ (fixtures.find((item) => item.operation === operation)).value.payload);

/**
 * Prepares the meet of a node started with support/node-harness.mjs:
 * - `refs`: one uploaded evidence document of the harness principal, usable as rule text and instrument;
 * - `filing` and `record`: a case receipt filed by that principal as case clerk, and the case it created;
 * - `meetingContext`: an appointed official (`appointment`, eligible for the procedure-official functions), an
 *   individual routing policy, a procedure bundle with its notice and appeal policies, and the confirmed rule
 *   manifest that pins them, with `registrar` and `register(operation, payload, targetId, approvalTerms)` to
 *   register more.
 * The scenario functions in this folder take `meetingContext` as their meeting context. The harness grant is
 * the evidence submitter again when this returns.
 * @param {any} node The value returned by startTestNode.
 * @param {{ bundle?: object }} [changes] Fields to add to the procedure bundle before it is sealed, such as
 *   report or fee policies.
 */
export async function meetingWorld(node, { bundle: bundleChanges = {} } = {}) {
  const { grant, command, send, call, saveGrants, approve } = node;
  const { meetId, workspaceId } = node.config;
  const scope = { meetId, coverage: 'MEET', cellIds: [], eventIds: [], roundIds: [], attemptIds: [] };
  const acted = async (cmd) => {
    const reply = await send(cmd);
    assert.equal(reply.status, 200, cmd.operation + ' ' + JSON.stringify(reply.body));
    return reply.body.resultRef;
  };

  saveGrants(grant);
  const content = Buffer.from('Synthetic meet rules and appointment instrument');
  const document = {
    uploadId: randomUUID(),
    expectedDigest: 'sha256:' + createHash('sha256').update(content).digest('hex'),
    expectedSize: String(content.length),
  };
  await acted(command('BeginBlobUpload', { ...document, mediaType: 'text/plain', scope }));
  const range = `bytes 0-${content.length - 1}/${content.length}`;
  const headers = { 'content-type': 'application/octet-stream', 'content-range': range };
  assert.equal((await call('PUT', `/blob-uploads/${document.uploadId}/content`, content, headers)).status, 200);
  await acted(command('CompleteBlobUpload', document));
  const refs = [{ kind: 'DOCUMENT', digest: document.expectedDigest }];

  saveGrants({ ...grant, permission: 'case-clerk' });
  const receipt = example('RecordCaseReceipt');
  Object.assign(receipt, { caseId: randomUUID(), scope, evidenceRefs: refs });
  const filing = { ...command('RecordCaseReceipt', receipt), targetId: receipt.caseId };
  await acted(filing);
  const record = (await call('GET', '/resources/cases/' + receipt.caseId)).body;

  const registrar = { ...grant, permission: 'authority-registrar' };
  const authorityId = randomUUID();
  saveGrants(registrar);
  /**
   * Registers an authority record under a local approval of its exact payload.
   * @param {string} operation
   * @param {object} payload
   * @param {string} targetId
   * @param {object} [extra] Further approval terms, such as appointment evidence.
   */
  const register = async (operation, payload, targetId, extra = {}) => {
    approve({
      workspaceId,
      meetId,
      principalId: grant.principalId,
      authorityId,
      operation,
      payloadDigest: digest(payload),
      validFrom: grant.validFrom,
      validUntil: grant.validUntil,
      verifiedByPersonId: randomUUID(),
      verificationMethod: 'Synthetic appointment and adoption check',
      evidenceRefs: refs,
      ...extra,
    });
    return acted({ ...command(operation, payload), targetId });
  };
  const { policy: routingPolicy } = example('RegisterAuthorityPolicy');
  const { appointment } = example('RegisterOfficialAppointment');
  const { bundle } = example('RegisterProcedureBundle');
  const { manifest } = example('ConfirmRuleManifest');
  const doc = { ...routingPolicy.ruleRefs[0], documentDigest: document.expectedDigest, verification: 'EVENT_ADOPTED' };
  Object.assign(appointment, {
    role: 'RTS_JURY',
    scope,
    validFrom: grant.validFrom,
    validUntil: grant.validUntil,
    appointingAuthorityId: authorityId,
    basis: [doc],
    instrumentRefs: refs,
    eligibleFunctions: [
      'ConfirmRuleManifest',
      'RouteCase',
      'LinkCases',
      'FreezeCaseRecord',
      'ConstitutePanel',
      'DraftDecision',
      'OpenDeliberation',
      'RecordBallot',
      'CloseBallot',
      'IssueDecision',
      'RecordDecisionNotice',
      'RecordDecisionApplication',
      'ConfirmDecisionApplication',
      'ReferToExternalAuthority',
      'CloseProcedureCase',
    ],
  });
  await register('RegisterOfficialAppointment', { appointment }, appointment.appointmentId, {
    qualificationEvidenceRefs: refs,
    compatibilityEvidenceRefs: refs,
  });
  Object.assign(routingPolicy, {
    scope,
    decisionKind: 'OTHER',
    method: 'INDIVIDUAL',
    minimumDistinctMembers: 1,
    quorumRequired: 1,
    requiredSeats: [{ role: appointment.role, count: 1 }],
    authorityRoles: [appointment.role],
    ruleRefs: [doc],
    permittedEffectKinds: ['REFERRAL_ONLY', 'MANUAL_OUTCOME_ONLY'],
  });
  await register('RegisterAuthorityPolicy', { policy: routingPolicy, approvalEvidence: refs }, routingPolicy.policyId);
  Object.assign(bundle, {
    scope,
    deadlinePolicies: [],
    publicationPolicies: [],
    noticePolicies: [
      {
        policyId: routingPolicy.noticePolicyId,
        purpose: 'DECISION_SERVICE',
        allowedChannels: ['PERSONAL_DELIVERY'],
        recipientSources: ['REPORTER'],
        deadlinePolicyId: null,
        ruleRefs: [doc],
      },
    ],
    appealPolicies: [
      {
        policyId: routingPolicy.appealPolicyId,
        scope,
        ordinaryAppealAllowed: false,
        standing: ['ATHLETE'],
        admissibilityAuthorityPolicyId: routingPolicy.policyId,
        meritsAuthorityPolicyId: null,
        deadlinePolicyId: null,
        automaticStay: 'NONE',
        stayScopePolicyId: null,
        correctionAuthorityPolicyId: null,
        finalityRuleRefs: [{ ...doc, clause: 'Ordinary appeal restrictions' }],
        feePolicyRef: null,
      },
    ],
    ...bundleChanges,
  });
  const { bundleDigest: _, ...contents } = bundle;
  bundle.bundleDigest = digest(contents);
  await register('RegisterProcedureBundle', { bundle, authorityEvidence: refs }, bundle.bundleId);
  Object.assign(manifest, {
    scope,
    jurisdiction: 'LOCAL_NON_OFFICIAL',
    revision: '1',
    activation: 'VERIFIED_FOR_EVENT',
    documents: [doc],
    adoptionEvidence: [
      {
        documentId: doc.documentId,
        printing: 'One',
        effectiveDate: grant.validFrom.slice(0, 10),
        adoptionReference: 'Synthetic meet resolution',
        corrigenda: 'None',
        variations: 'None',
        participantCategory: 'All participants',
      },
    ],
    authorityPolicyPins: [
      {
        policyId: routingPolicy.policyId,
        policyRevision: routingPolicy.policyRevision,
        policyDigest: digest(routingPolicy),
      },
    ],
    procedureBundleDigest: bundle.bundleDigest,
    calculationBundleDigest: document.expectedDigest,
    verifiedByAppointmentIds: [appointment.appointmentId],
  });
  await register('ConfirmRuleManifest', { manifest, expectedManifestRevision: '0' }, manifest.manifestId, {
    verifierAttestations: [
      {
        appointmentId: appointment.appointmentId,
        personId: appointment.personId,
        generation: appointment.generation,
        evidenceRefs: refs,
      },
    ],
  });
  saveGrants(grant);
  return {
    scope,
    refs,
    document: { ...document, content },
    filing,
    record,
    meetingContext: { register, registrar, appointment, manifest, bundle, routingPolicy },
  };
}
