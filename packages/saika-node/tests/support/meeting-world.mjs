// SPDX-License-Identifier: Apache-2.0
// @ts-check
// A prepared meet for HTTP scenarios that need adopted rules and appointed officials but no earlier
// procedure. It registers them directly through commands instead of running a referral hearing first.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import {
  adoption,
  attestation,
  authorityPin,
  example,
  registrationApproval,
  seal,
  meetingAppointment,
  meetingBundle,
} from './procedure-fixtures.mjs';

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
    approve(registrationApproval({ workspaceId, meetId, grant, authorityId, refs }, operation, payload, extra));
    return acted({ ...command(operation, payload), targetId });
  };
  const { policy: routingPolicy } = example('RegisterAuthorityPolicy');
  const { manifest } = example('ConfirmRuleManifest');
  const doc = { ...routingPolicy.ruleRefs[0], documentDigest: document.expectedDigest, verification: 'EVENT_ADOPTED' };
  const appointment = meetingAppointment({ scope, grant, authorityId, doc, refs });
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
  const bundle = meetingBundle(scope, doc, routingPolicy);
  Object.assign(bundle, bundleChanges);
  seal(bundle, 'bundleDigest');
  await register('RegisterProcedureBundle', { bundle, authorityEvidence: refs }, bundle.bundleId);
  Object.assign(manifest, {
    scope,
    ...adoption(doc, grant.validFrom),
    authorityPolicyPins: [authorityPin(routingPolicy)],
    procedureBundleDigest: bundle.bundleDigest,
    calculationBundleDigest: document.expectedDigest,
    verifiedByAppointmentIds: [appointment.appointmentId],
  });
  await register('ConfirmRuleManifest', { manifest, expectedManifestRevision: '0' }, manifest.manifestId, {
    verifierAttestations: [attestation(appointment, refs)],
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
