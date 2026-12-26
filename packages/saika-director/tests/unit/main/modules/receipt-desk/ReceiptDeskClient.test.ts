// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { ReceiptDeskClient } from '@/main/modules/receipt-desk/ReceiptDeskClient';
import type { DeskReceiptCommand, PartyCommand } from '@/shared/ipc/contracts/receiptDesk.contract';

import {
  ack,
  capabilities,
  caseFacts,
  caseId,
  caseRecord,
  commandId,
  digestOf,
  meetId,
  otherId,
  principalId,
  ref,
  scope,
  time,
  useDeskNode,
  workspaceId,
} from './deskFixtures';

const desk = useDeskNode();
const open = () => ReceiptDeskClient.open(desk.enrollment(), principalId);
const caseRef = (id = caseId) => ref('cases', 'ProcedureCase', id);
const casePath = '/api/v3/resources/cases/' + caseId;
const entryId = '00000000-0000-4000-8000-000000000010';
const entryRef = ref('ledger-outcomes', 'LedgerOutcome', entryId);
const problem = (status: number, code: string) => ({ status, json: { code } });

describe('ReceiptDeskClient status', () => {
  it('derives what the desk may file from the mode and the supported commands', async () => {
    const supportedCommands = ['RecordCaseReceipt', 'RecordAppealReceipt', 'RecordPartySubmission'];
    desk.node.serve(() => ({ json: capabilities({ supportedCommands }) }));
    const client = await open();
    await expect(client.status()).resolves.toMatchObject({
      context: { ...desk.context(), profileId: capabilities().profileId },
      mode: 'ACTIVE',
      canReceive: true,
      canLinkAppeal: true,
      canRecordSubmission: true,
    });
    desk.node.serve(() => ({ json: capabilities({ supportedCommands: ['RecordCaseReceipt'] }) }));
    await expect(client.status()).resolves.toMatchObject({
      canReceive: true,
      canLinkAppeal: false,
      canRecordSubmission: false,
    });
    desk.node.serve(() => ({ json: capabilities({ supportedCommands, mode: 'RECOVERY' }) }));
    await expect(client.status()).resolves.toMatchObject({
      mode: 'RECOVERY',
      canReceive: false,
      canLinkAppeal: false,
      canRecordSubmission: false,
    });
  });
});

describe('ReceiptDeskClient reads', () => {
  it('lists the receipts of a page with their summaries', async () => {
    desk.node.serve(({ path }) => {
      if (path.startsWith('/api/v3/resources/cases?')) return { json: { items: [caseRef()], next: otherId } };
      if (path === casePath) return { json: caseRecord() };
      return undefined;
    });
    const client = await open();
    await expect(client.list(null)).resolves.toEqual({
      items: [{ caseId, receiptNumber: caseId, caseKind: 'OTHER', enteredAt: caseRecord().enteredAt }],
      next: otherId,
    });
    await client.list(otherId);
    expect(desk.calls()).toEqual([
      'GET /api/v3/resources/cases?limit=8',
      'GET ' + casePath,
      'GET /api/v3/resources/cases?limit=8&after=' + otherId,
      'GET ' + casePath,
    ]);
  });

  it.each([
    ['too many references', { items: Array.from({ length: 9 }, () => caseRef()), next: null }],
    ['another resource', { items: [{ ...caseRef(), kind: 'deliberations' }], next: null }],
    ['another schema', { items: [{ ...caseRef(), schemaId: 'Deliberation' }], next: null }],
    ['an inconsistent reference', { items: [caseRef(), { ...caseRef(), href: caseRef(otherId).href }], next: null }],
    ['an invalid cursor', { items: [caseRef()], next: '' }],
  ] as const)('rejects %s before following any reference', async (_, json) => {
    desk.node.serve(() => ({ json }));
    await expect((await open()).list(null)).rejects.toMatchObject({ name: 'ZodError' });
    expect(desk.calls()).toEqual(['GET /api/v3/resources/cases?limit=8']);
  });

  it('reads a receipt and its original revision', async () => {
    const original = { ...caseRecord(), caseDigest: digestOf('c') };
    desk.node.serve(({ path }) => ({ json: path.endsWith('?revision=1') ? original : caseRecord() }));
    const client = await open();
    await expect(client.get(caseId)).resolves.toMatchObject({ caseId, receiptNumber: caseId });
    await expect(client.original(caseId)).resolves.toMatchObject({ caseDigest: digestOf('c') });
    expect(desk.calls()).toEqual(['GET ' + casePath, 'GET ' + casePath + '?revision=1']);
  });

  it('reads a receipt entered by a legacy clerk as entered by that account', async () => {
    const { enteredByPrincipalId: _, ...legacy } = caseRecord({ enteredByPersonId: principalId });
    desk.node.serve(() => ({ json: legacy }));
    await expect((await open()).get(caseId)).resolves.toMatchObject({
      enteredByPrincipalId: principalId,
      enteredByPersonId: null,
    });
  });

  it.each([
    ['another case', { caseId: otherId }],
    ['another meet', { scope: scope({ meetId: otherId }) }],
    ['another account', { enteredByPrincipalId: otherId }],
  ])('refuses a receipt of %s', async (_name, change) => {
    desk.node.serve(() => ({ json: caseRecord(change) }));
    await expect((await open()).get(caseId)).rejects.toThrow('The Node returned a receipt outside this desk.');
  });
});

describe('ReceiptDeskClient receive', () => {
  const expiresAt = () => new Date(Date.now() + 30_000).toISOString();
  const filing = (payload: Record<string, unknown> = {}): DeskReceiptCommand =>
    ({ commandId, expiresAt: expiresAt(), payload: { ...caseFacts(), receiptEvidence: time(), ...payload } }) as never;

  it('files a case receipt and checks the acknowledgement', async () => {
    desk.node.serve(({ body }) => ({
      json: ack((body as { operation: string }).operation, caseId, caseRef()),
    }));
    const command = filing();
    await expect((await open()).receive(command)).resolves.toBe(caseId);
    const { caseKind, facts, ...common } = command.payload;
    expect(desk.node.requests[0]).toMatchObject({
      method: 'POST',
      path: '/api/v3/commands',
      body: {
        schemaVersion: '3.0',
        workspaceId,
        commandId,
        targetId: caseId,
        expiresAt: command.expiresAt,
        operation: 'RecordCaseReceipt',
        payload: { ...common, caseKind, facts },
      },
    });
  });

  it('files an appeal receipt with the decision under review and the grounds', async () => {
    desk.node.serve(() => ({ json: ack('RecordAppealReceipt', caseId, caseRef()) }));
    const command = filing({ caseKind: 'APPEAL', appealedDecisionId: otherId });
    await (await open()).receive(command);
    const { appealedDecisionId: _, facts, caseKind: __, ...common } = command.payload;
    expect(desk.node.requests[0]!.body).toMatchObject({
      operation: 'RecordAppealReceipt',
      payload: { ...common, grounds: facts, targetDecisionId: otherId },
    });
    expect((desk.node.requests[0]!.body as { payload: object }).payload).not.toHaveProperty('caseKind');
  });

  it('checks the meet, the validity period and the appeal reference before sending', async () => {
    const client = await open();
    await expect(client.receive(filing({ scope: scope({ meetId: otherId }) }))).rejects.toThrow(
      'The receipt is for a different meet.',
    );
    await expect(
      client.receive({ ...filing(), expiresAt: new Date(Date.now() + 120_000).toISOString() }),
    ).rejects.toThrow('A filing request is valid for at most one minute.');
    await expect(client.receive(filing({ appealedDecisionId: otherId }))).rejects.toThrow(
      'Only an appeal can identify a decision under review.',
    );
    expect(desk.node.requests).toEqual([]);
  });

  it('explains an expired filing request and passes other problems on', async () => {
    const client = await open();
    desk.node.serve(() => problem(410, 'COMMAND_EXPIRED'));
    await expect(client.receive(filing())).rejects.toThrow(
      'The filing request expired. Look up this filing, or use Edit original draft to submit it again.',
    );
    desk.node.serve(() => problem(503, 'STORAGE_FAULT'));
    await expect(client.receive(filing())).rejects.toThrow(
      'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage is restored.',
    );
  });

  it.each([
    ['operation', ack('RecordAppealReceipt', caseId, caseRef())],
    ['command', ack('RecordCaseReceipt', caseId, caseRef(), otherId)],
    ['target', ack('RecordCaseReceipt', otherId, caseRef())],
    ['result', ack('RecordCaseReceipt', caseId, caseRef(otherId))],
  ])('refuses an acknowledgement of another %s', async (_name, reply) => {
    desk.node.serve(() => ({ json: reply }));
    await expect((await open()).receive(filing())).rejects.toThrow(
      'The Node returned a different receipt acknowledgement.',
    );
  });
});

describe('ReceiptDeskClient history', () => {
  const partyRecord = (extra: Record<string, unknown> = {}) => ({
    entryId,
    workspaceId,
    recordedByPrincipalId: principalId,
    recordedByPersonId: null,
    enteredAt: '2026-12-01T11:00:00.000Z',
    operation: 'RecordPartySubmission',
    caseId,
    partyId: otherId,
    submissionKind: 'STATEMENT',
    text: 'Statement',
    evidenceRefs: [],
    received: time(),
    ...extra,
  });
  const outcome = (bytes: Buffer, extra: Record<string, unknown> = {}) => ({
    resourceId: entryId,
    resourceKind: 'PARTY_SUBMISSION',
    revision: '2',
    recordDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    state: 'RECEIVED_PENDING_REVIEW',
    relatedRefs: [caseRef()],
    blockingConditionIds: [],
    ...extra,
  });
  const serveHistory = (record: unknown, extra: Record<string, unknown> = {}, next: string | null = null) => {
    const bytes = Buffer.from(JSON.stringify(record));
    desk.node.serve(({ path }) => {
      if (path.startsWith('/api/v3/resources/ledger-outcomes?')) return { json: { items: [entryRef], next } };
      if (path === '/api/v3/resources/ledger-outcomes/' + entryId) return { json: outcome(bytes, extra) };
      if (path.startsWith('/api/v3/blobs/')) return { bytes, type: 'application/octet-stream' };
      return undefined;
    });
    return outcome(bytes, extra).recordDigest;
  };

  it('reads the party submissions of a case from the ledger outcomes and their records', async () => {
    const recordDigest = serveHistory(partyRecord());
    await expect((await open()).history(caseId, otherId)).resolves.toEqual({
      items: [{ revision: '2', recordDigest, record: partyRecord() }],
      next: null,
    });
    expect(desk.calls()).toEqual([
      'GET /api/v3/resources/ledger-outcomes?caseId=' + caseId + '&limit=8&after=' + otherId,
      'GET /api/v3/resources/ledger-outcomes/' + entryId,
      'GET /api/v3/blobs/' + recordDigest,
    ]);
  });

  it('keeps the next cursor when every entry was filtered out', async () => {
    serveHistory(partyRecord(), { resourceKind: 'DECISION', state: 'ISSUED' }, otherId);
    await expect((await open()).history(caseId, null)).resolves.toEqual({ items: [], next: otherId });
    expect(desk.calls()).toEqual([
      'GET /api/v3/resources/ledger-outcomes?caseId=' + caseId + '&limit=8',
      'GET /api/v3/resources/ledger-outcomes/' + entryId,
    ]);
  });

  it('skips outcomes that are neither party submissions nor external decision evidence', async () => {
    serveHistory(partyRecord(), { resourceKind: 'DECISION', state: 'ISSUED' });
    await expect((await open()).history(caseId, null)).resolves.toEqual({ items: [], next: null });
  });

  it.each([
    ['an outcome of another case', partyRecord(), { relatedRefs: [caseRef(otherId)] }, 'from a different case'],
    ['an unknown state', partyRecord(), { state: 'REVIEWED' }, 'Unrecognized case history state.'],
    ['a record of another case', partyRecord({ caseId: otherId }), {}, 'does not match the receipt desk'],
    ['a record of another account', partyRecord({ recordedByPrincipalId: otherId }), {}, 'does not match'],
  ])('refuses %s', async (_name, record, extra, message) => {
    serveHistory(record, extra);
    await expect((await open()).history(caseId, null)).rejects.toThrow(message);
  });
});

describe('ReceiptDeskClient recordSubmission', () => {
  const submission = (): PartyCommand =>
    ({
      commandId,
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      payload: {
        caseId,
        partyId: otherId,
        submissionKind: 'STATEMENT',
        text: 'Statement',
        evidenceRefs: [],
        received: time(),
        expectedCaseRevision: '1',
      },
    }) as never;

  it('records a party submission and returns its ledger entry', async () => {
    desk.node.serve(() => ({ json: ack('RecordPartySubmission', caseId, entryRef) }));
    const value = submission();
    await expect((await open()).recordSubmission(value)).resolves.toEqual({ status: 'RECORDED', entryId });
    expect(desk.node.requests[0]!.body).toEqual({
      ...value,
      schemaVersion: '3.0',
      workspaceId,
      targetId: caseId,
      operation: 'RecordPartySubmission',
    });
  });

  it('reports a changed case revision and an expired request as results', async () => {
    const client = await open();
    desk.node.serve(() => problem(409, 'CASE_REVISION_MISMATCH'));
    await expect(client.recordSubmission(submission())).resolves.toEqual({ status: 'REVISION_CHANGED' });
    desk.node.serve(() => problem(410, 'COMMAND_EXPIRED'));
    await expect(client.recordSubmission(submission())).resolves.toEqual({ status: 'EXPIRED' });
    desk.node.serve(() => problem(409, 'OTHER_CONFLICT'));
    await expect(client.recordSubmission(submission())).rejects.toThrow(
      'Records desk request was declined (HTTP 409).',
    );
  });

  it('refuses an acknowledgement of another command or case', async () => {
    const client = await open();
    for (const reply of [
      ack('RecordPartySubmission', caseId, entryRef, otherId),
      ack('RecordPartySubmission', otherId, entryRef),
    ]) {
      desk.node.serve(() => ({ json: reply }));
      await expect(client.recordSubmission(submission())).rejects.toThrow(
        'The Node returned a different submission acknowledgement.',
      );
    }
    desk.node.serve(() => ({ json: ack('RecordCaseReceipt', caseId, entryRef) }));
    await expect(client.recordSubmission(submission())).rejects.toThrow();
  });
});

describe('ReceiptDeskClient roster rulings', () => {
  const eventId = '00000000-0000-4000-8000-000000000020';
  const localCaseId = '00000000-0000-4000-8000-000000000021';
  const decisionId = '00000000-0000-4000-8000-000000000022';
  const documentDigest = digestOf('d');
  const eligibility = (extra: Record<string, unknown> = {}) =>
    caseRecord({
      caseKind: 'ELIGIBILITY',
      sourceReceiptNumber: localCaseId,
      evidenceRefs: [{ kind: 'DOCUMENT', digest: documentDigest }],
      ...extra,
    });
  const ruling = (extra: Record<string, unknown> = {}) => ({
    workspaceId,
    meetId,
    caseId,
    requestId: localCaseId,
    eventId,
    teamId: 'TEAM-1',
    baseRevision: '1',
    resultingRevision: '2',
    decisionId,
    decisionRevision: '1',
    decisionDigest: digestOf('e'),
    documentDigest,
    disposition: 'APPROVE_PROSPECTIVE_CHANGE',
    state: 'CURRENT',
    recordedAt: '2026-12-01T12:00:00.000Z',
    ...extra,
  });
  const serveCase = (current: Record<string, unknown>, original = eligibility()) =>
    desk.node.serve(({ path }) => {
      if (path === casePath + '?revision=1') return { json: { ...original, caseDigest: digestOf('c') } };
      if (path === casePath) return { json: current };
      return undefined;
    });
  const review = { localCaseId, centralCaseId: caseId, evidenceEntryId: null, digest: documentDigest, eventId };

  it('confirms that the eligibility receipt carries the filed roster document', async () => {
    serveCase(eligibility({ caseRevision: '3', lifecycle: 'DECIDED', decisionHeadId: decisionId }));
    await expect((await open()).reviewRosterCase(review)).resolves.toMatchObject({
      caseId,
      caseRevision: '3',
      lifecycle: 'DECIDED',
      decisionHeadId: decisionId,
      documentDigest,
      originalReceiptDigest: digestOf('c'),
      evidenceEntryId: null,
    });
  });

  it('refuses a receipt that does not identify the roster request, its event or its document', async () => {
    const client = await open();
    serveCase(eligibility(), eligibility({ sourceReceiptNumber: otherId }));
    await expect(client.reviewRosterCase(review)).rejects.toThrow(
      'The eligibility receipt does not identify this roster request and event.',
    );
    serveCase(eligibility(), eligibility({ scope: scope({ coverage: 'EVENTS', eventIds: [otherId] }) }));
    await expect(client.reviewRosterCase(review)).rejects.toThrow('does not identify this roster request');
    serveCase(eligibility());
    await expect(client.reviewRosterCase({ ...review, digest: digestOf('0') })).rejects.toThrow(
      'The recorded document digest does not match the filed roster request.',
    );
    serveCase(eligibility({ receiptNumber: otherId }));
    await expect(client.reviewRosterCase(review)).rejects.toThrow(
      'The current receipt does not cover the verified filing.',
    );
  });

  it('accepts only the current prospective approval of the verified receipt', async () => {
    const client = await open();
    serveCase(eligibility({ caseRevision: '3', lifecycle: 'DECIDED', decisionHeadId: decisionId }));
    const verified = await client.reviewRosterCase(review);
    const serveRuling = (json: unknown) =>
      desk.node.serve(({ path }) => (path === casePath + '/roster-ruling' ? { json } : undefined));
    serveRuling(ruling());
    await expect(client.approvedRoster(verified, localCaseId)).resolves.toEqual(ruling());
    for (const value of [null, ruling({ state: 'SUPERSEDED' }), ruling({ disposition: 'DENY_CHANGE' })]) {
      serveRuling(value);
      await expect(client.approvedRoster(verified, localCaseId)).rejects.toThrow(
        'This case has no current, confirmed prospective roster approval.',
      );
    }
    for (const value of [
      ruling({ meetId: otherId }),
      ruling({ decisionId: otherId }),
      ruling({ requestId: otherId }),
    ]) {
      serveRuling(value);
      await expect(client.approvedRoster(verified, localCaseId)).rejects.toThrow(
        'The ruling differs from the verified roster receipt.',
      );
    }
  });
});
