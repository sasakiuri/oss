// SPDX-License-Identifier: Apache-2.0
// A records office in which every implemented command is available to some permission.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import operations from '@sasakiuri/saika-protocol/v3/contracts/operation-registry.json' with { type: 'json' };

import { NodeStore } from '../../src/app/node-store.mjs';
import { authorityPayloadDigest, receiptScopeKey } from '../../src/procedure-validation.mjs';

import { startTestNode } from './node-harness.mjs';

/**
 * Adds every optional office section to `config` and opens its ledger once to register a collection plan
 * and an appointment for capture seals through commands. Open `new NodeStore(config)` (or start the
 * service with the same values) afterwards. With `sealPublicKey` (a PEM public key), the plan's segment is
 * captured by the registered venue and its seals are signed with that key.
 * @param {{ database: string, workspaceId: string, meetId: string, nodeId: string, ownerEpoch: string }} config
 * @param {{ sealPublicKey?: string }} [options]
 */
export function prepareRecordsOffice(config, { sealPublicKey } = {}) {
  const scopeId = randomUUID();
  const scope = { meetId: config.meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const venue = { venueId: randomUUID(), sourceEpoch: randomUUID(), entryIds: [randomUUID()] };
  Object.assign(config, {
    mode: 'ACTIVE',
    meetCloseout: {
      archiveDirectory: 'verified-archive',
      statementFile: 'signed-closeout.json',
      custodianPublicKeyFile: 'custodian.pem',
      originalFiles: [],
    },
    receiptDeskRegisters: [
      {
        scope,
        desks: [{ deskId: config.nodeId, storeEpoch: config.ownerEpoch, channel: 'Office', source: 'LOCAL' }],
        scopeId,
      },
    ],
    scheduledRuns: [
      {
        scope,
        run: {
          runId: randomUUID(),
          cellId: randomUUID(),
          planId: randomUUID(),
          ruleManifestId: randomUUID(),
          currentStepId: randomUUID(),
          state: 'PLANNED',
          lifecycleEpoch: '0',
          controlRevision: '0',
          blockingConditionIds: [],
        },
      },
    ],
    venueResultRegisters: [
      {
        scopeId,
        scope,
        venues: [venue],
        ruleDependencies: [{ kind: 'RULE', id: randomUUID(), revision: '1', digest: 'sha256:' + 'a'.repeat(64) }],
      },
    ],
  });
  const principal = { principalId: randomUUID(), workspaceId: config.workspaceId, meetId: config.meetId };
  // A venue official seals capture segments only under a registered collection plan and an appointment
  // that includes SubmitCaptureSeal (ArchivedCollectionSeals.canRecord). An organizer reads scheduled runs
  // under an ORGANIZER appointment for ChangeRunLifecycle. Establish these through commands; one person
  // holds the appointment for both.
  const official = { personId: randomUUID(), appointmentId: randomUUID(), appointmentGeneration: '0' };
  const filing = structuredClone(fixtures.find((f) => f.operation === 'RecordCaseReceipt').value.payload);
  const plan = {
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    planId: randomUUID(),
    scopeId,
    runId: config.scheduledRuns[0].run.runId,
    revision: '1',
    segments: [
      {
        segmentId: randomUUID(),
        attemptId: randomUUID(),
        bindingId: randomUUID(),
        sourceInstanceId: randomUUID(),
        sourceGeneration: randomUUID(),
        streamId: randomUUID(),
        firstSeq: '1',
        requirement: 'REQUIRED',
        closureBasisAllowed: ['DEVICE_SEAL'],
      },
    ],
  };
  if (sealPublicKey) {
    const [segment] = plan.segments;
    Object.assign(segment, { sourceInstanceId: venue.venueId, sourceGeneration: venue.sourceEpoch });
    Object.assign(plan, { sealPublicKeys: { [segment.segmentId]: sealPublicKey } });
  }
  const store = new NodeStore(config);
  try {
    const submit = (permission, operation, payload, targetId = randomUUID(), authorityApprovals = []) => {
      const cmd = {
        schemaVersion: '3.0',
        operation,
        commandId: randomUUID(),
        targetId,
        workspaceId: config.workspaceId,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        payload,
      };
      const reply = store.submit({ ...principal, permission, authorityApprovals }, Buffer.from(JSON.stringify(cmd)));
      assert.equal(reply.phase, 'COMMITTED', JSON.stringify(reply));
    };
    const upload = (bytes, mediaType) => {
      const file = {
        uploadId: randomUUID(),
        expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        expectedSize: String(bytes.length),
        mediaType,
        scope,
      };
      submit('evidence-submitter', 'BeginBlobUpload', file);
      store.blobs.put(config.workspaceId, principal.principalId, file.uploadId, 0, bytes.length, bytes);
      const { uploadId, expectedDigest, expectedSize } = file;
      submit('evidence-submitter', 'CompleteBlobUpload', { uploadId, expectedDigest, expectedSize });
      return expectedDigest;
    };
    const planDigest = upload(Buffer.from(JSON.stringify(plan)), 'application/vnd.saika.collection-plan+json');
    Object.assign(filing, { caseId: randomUUID(), scope, evidenceRefs: [{ kind: 'DOCUMENT', digest: planDigest }] });
    submit('case-clerk', 'RecordCaseReceipt', filing, filing.caseId);
    config.scheduledRuns[0].collectionPlan = { caseId: filing.caseId, planDigest };

    const instrument = upload(Buffer.from('Appointment instrument'), 'text/plain');
    const refs = [{ kind: 'DOCUMENT', digest: instrument }];
    const { appointment } = structuredClone(
      fixtures.find((f) => f.operation === 'RegisterOfficialAppointment').value.payload,
    );
    const authorityId = randomUUID();
    Object.assign(appointment, {
      appointmentId: official.appointmentId,
      personId: official.personId,
      generation: official.appointmentGeneration,
      role: 'ORGANIZER',
      scope,
      validFrom: new Date(Date.now() - 60000).toISOString(),
      validUntil: new Date(Date.now() + 600000).toISOString(),
      appointingAuthorityId: authorityId,
      instrumentRefs: refs,
      eligibleFunctions: ['SubmitCaptureSeal', 'ChangeRunLifecycle'],
    });
    appointment.basis[0].documentDigest = instrument;
    const payload = { appointment };
    submit('authority-registrar', 'RegisterOfficialAppointment', payload, appointment.appointmentId, [
      {
        ...principal,
        authorityId,
        operation: 'RegisterOfficialAppointment',
        payloadDigest: authorityPayloadDigest(payload),
        validFrom: new Date(Date.now() - 60000).toISOString(),
        validUntil: new Date(Date.now() + 60000).toISOString(),
        verifiedByPersonId: randomUUID(),
        verificationMethod: 'Synthetic appointment check',
        evidenceRefs: refs,
        qualificationEvidenceRefs: refs,
        compatibilityEvidenceRefs: refs,
      },
    ]);
  } finally {
    store.close();
  }
  /** Local approval pins that enable every operation that requires one. */
  const approvals = Object.keys(operations).map((operation) => ({
    ...principal,
    operation,
    validFrom: new Date(Date.now() - 60000).toISOString(),
    validUntil: new Date(Date.now() + 600000).toISOString(),
  }));
  /**
   * Grant terms that satisfy every permission: its scope, venue, appointment, case assignment (the filed
   * case) and the procedure owner binding of this office.
   */
  const terms = {
    scopeId,
    scopeDigest: receiptScopeKey(scope),
    prepareCandidates: true,
    caseIds: [filing.caseId],
    referralOwner: { nodeId: config.nodeId, epoch: config.ownerEpoch },
    venueId: venue.venueId,
    sourceEpoch: venue.sourceEpoch,
    ...official,
  };
  return { principal, approvals, terms, scope, scopeId, plan, venue };
}

/**
 * Starts a Node (support/node-harness.mjs) over a prepared records office, with local approvals for its
 * principal. `grant(permission)` enrolls the harness client as that principal with every grant term.
 * @param {import('node:test').TestContext} t
 */
export async function startRecordsOffice(t) {
  const node = await startTestNode(t, { mode: null });
  const ledger = { ...node.config, database: join(node.dir, node.config.database) };
  const office = prepareRecordsOffice(ledger);
  Object.assign(node.config, ledger, { database: node.config.database });
  node.approve(...office.approvals);
  await node.start();
  /** @param {string} permission */
  const grant = (permission) =>
    node.saveGrants({ ...node.grant, ...office.principal, ...office.terms, grantId: randomUUID(), permission });
  return { node, office, grant };
}
