// SPDX-License-Identifier: Apache-2.0
import { wireDigest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';
import { describe, expect, it } from 'vitest';

import { BallotDeskClient } from '@/main/modules/receipt-desk/BallotDeskClient';
import type { BallotContext } from '@/shared/ipc/contracts/ballotDesk.contract';
import type { ProcedureRequest } from '@/shared/ipc/contracts/caseProcedure.schema';

import {
  ack,
  capabilities,
  caseId,
  caseRecord,
  commandId,
  digestOf,
  otherId,
  personId,
  principalId,
  profileId,
  ref,
  scope,
  time,
  useDeskNode,
  workspaceId,
} from './deskFixtures';

const desk = useDeskNode();
const proposalId = '00000000-0000-4000-8000-000000000030';
const panelId = '00000000-0000-4000-8000-000000000031';
const cutId = '00000000-0000-4000-8000-000000000032';
const noticeId = '00000000-0000-4000-8000-000000000033';
const decisionId = '00000000-0000-4000-8000-000000000034';
const policyId = '00000000-0000-4000-8000-000000000035';
const appointmentId = '00000000-0000-4000-8000-000000000036';
const consultationId = '00000000-0000-4000-8000-000000000037';

const open = (expected?: BallotContext) => BallotDeskClient.open(desk.enrollment({ personId }), principalId, expected);
const caseRef = (id = caseId) => ref('cases', 'ProcedureCase', id);
const problem = (status: number, code: string) => ({ status, json: { code } });

const cutBody = {
  caseId,
  cutId,
  caseRevision: '1',
  evidenceIds: [],
  partySubmissionIds: [],
  consultationIds: [],
};
const cut = { ...cutBody, cutDigest: wireDigest(cutBody) };
const target = { targetKind: 'PROCEDURE', targetId: caseId };
const proposalBody = {
  proposalId,
  caseId,
  scope: scope(),
  evidenceCutId: cutId,
  evidenceCutDigest: cut.cutDigest,
  expectedCaseRevision: '1',
  findings: 'Findings',
  reasoning: 'Reasoning',
  ruleRefs: [],
  affectedTargets: [target],
  effects: [
    {
      effectId: otherId,
      kind: 'REFERRAL_ONLY',
      target,
      payload: { externalAuthorityName: 'Federation', referralId: otherId },
    },
  ],
};
const proposal = { ...proposalBody, proposalDigest: wireDigest(proposalBody) };
const pins = {
  caseId,
  proposalId,
  panelId,
  panelRevision: '1',
  proposalDigest: proposal.proposalDigest,
  evidenceCutDigest: cut.cutDigest,
  ballotRevision: '0',
};
const hearing = (viewer: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  ...pins,
  closedCutId: null,
  viewer: {
    personId,
    myBallot: null,
    canVote: true,
    canClose: true,
    allowAbstain: true,
    requiresOutstandingReason: false,
    closedBallotIds: [],
    ...viewer,
  },
  ...extra,
});
const review = (extra: Record<string, unknown> = {}) => ({
  proposalId,
  caseId,
  personId,
  proposalDigest: proposal.proposalDigest,
  evidenceCutDigest: cut.cutDigest,
  policyId,
  policyRevision: '1',
  appointments: [{ appointmentId, generation: '1', role: 'JURY' }],
  consultationIds: [consultationId],
  missingConsultationRoles: [],
  state: 'READY',
  ...extra,
});
const consultation = (extra: Record<string, unknown> = {}) => ({
  consultationId,
  consultedRole: 'TECHNICAL_DELEGATE',
  consultedPersonId: otherId,
  proposalDigest: proposal.proposalDigest,
  caseId,
  proposalId,
  evidenceCutDigest: cut.cutDigest,
  response: 'Advice',
  ...extra,
});
const resources = (overrides: Record<string, unknown> = {}) => {
  const values: Record<string, unknown> = {
    ['/api/v3/resources/deliberations/' + proposalId]: hearing(),
    ['/api/v3/resources/decision-proposals/' + proposalId]: proposal,
    ['/api/v3/resources/cases/' + caseId]: caseRecord(),
    ['/api/v3/resources/evidence-cuts/' + cutId]: cut,
    ['/api/v3/resources/individual-reviews/' + proposalId]: review(),
    ['/api/v3/resources/consultations/' + consultationId]: consultation(),
    ...overrides,
  };
  desk.node.serve(({ path }) => (path in values ? { json: values[path] } : undefined));
};

describe('BallotDeskClient status and lists', () => {
  it('reports the enrolled voter and the desk mode', async () => {
    desk.node.serve(() => ({ json: capabilities({ personId, mode: 'REPLAY' }) }));
    await expect((await open()).status()).resolves.toEqual({
      context: { ...desk.context(), profileId, personId },
      mode: 'REPLAY',
    });
  });

  it('accepts a full page of eight case references and keeps its cursor', async () => {
    const items = Array.from({ length: 8 }, () => caseRef());
    resources({ '/api/v3/resources/cases?limit=8': { items, next: otherId } });
    await expect((await open()).cases(null)).resolves.toEqual({ items: items.map((item) => item.id), next: otherId });
  });

  it('pages the visible cases, hearings and individual reviews', async () => {
    resources({
      ['/api/v3/resources/cases?limit=8&after=' + otherId]: { items: [caseRef()], next: null },
      '/api/v3/resources/deliberations?limit=8': {
        items: [ref('deliberations', 'Deliberation', proposalId)],
        next: otherId,
      },
      '/api/v3/resources/individual-reviews?limit=8': {
        items: [ref('individual-reviews', 'IndividualReview', proposalId)],
        next: null,
      },
    });
    const client = await open();
    await expect(client.cases(otherId)).resolves.toEqual({ items: [caseId], next: null });
    await expect(client.list(null)).resolves.toEqual({
      items: [{ proposalId, caseId, closedCutId: null }],
      next: otherId,
    });
    await expect(client.individualProposals(null)).resolves.toEqual({ items: [proposalId], next: null });
  });

  it('refuses a hearing of another proposal or voter', async () => {
    const client = await open();
    for (const value of [hearing({}, { proposalId: otherId }), hearing({ personId: otherId })]) {
      resources({ ['/api/v3/resources/deliberations/' + proposalId]: value });
      await expect(client.get(proposalId)).rejects.toThrow('The hearing belongs to another proposal or voter.');
    }
  });
});

describe('BallotDeskClient hearing materials', () => {
  it('reads the hearing, the proposal, the case and the evidence cut', async () => {
    resources();
    await expect((await open()).get(proposalId)).resolves.toMatchObject({
      hearing: { proposalId, viewer: { personId } },
      proposal: { proposalId, proposalDigest: proposal.proposalDigest },
      filing: { caseId },
      evidence: { cutId, cutDigest: cut.cutDigest },
    });
  });

  it('refuses a proposal or a cut whose contents differ from its digest', async () => {
    const client = await open();
    resources({ ['/api/v3/resources/decision-proposals/' + proposalId]: { ...proposal, findings: 'Changed' } });
    await expect(client.get(proposalId)).rejects.toThrow('The contents differ from the recorded digest.');
    resources({ ['/api/v3/resources/evidence-cuts/' + cutId]: { ...cut, evidenceIds: [otherId] } });
    await expect(client.get(proposalId)).rejects.toThrow('The contents differ from the recorded digest.');
  });

  it('refuses a proposal that does not match the hearing', async () => {
    const client = await open();
    resources({ ['/api/v3/resources/deliberations/' + proposalId]: { ...hearing(), caseId: otherId } });
    await expect(client.get(proposalId)).rejects.toThrow('The decision proposal does not match this hearing.');
    const body = {
      ...proposalBody,
      effects: [{ ...proposalBody.effects[0], target: { ...target, targetId: otherId } }],
    };
    resources({
      ['/api/v3/resources/decision-proposals/' + proposalId]: { ...body, proposalDigest: wireDigest(body) },
      ['/api/v3/resources/deliberations/' + proposalId]: hearing({}, { proposalDigest: wireDigest(body) }),
    });
    await expect(client.get(proposalId)).rejects.toThrow('The decision proposal does not match this hearing.');
  });

  it('refuses a case or cut that does not match the proposal', async () => {
    const client = await open();
    resources({ ['/api/v3/resources/cases/' + caseId]: caseRecord({ scope: scope({ coverage: 'EVENTS' }) }) });
    await expect(client.get(proposalId)).rejects.toThrow('The selected case and evidence do not match the proposal.');
  });

  it('reads an individual review with its consultations', async () => {
    resources();
    await expect((await open()).individualReview(proposalId)).resolves.toMatchObject({
      review: { proposalId, state: 'READY' },
      advice: [{ consultationId }],
      proposal: { proposalId },
    });
  });

  it('refuses an individual review of another official, a foreign consultation or a changed case', async () => {
    const client = await open();
    resources({ ['/api/v3/resources/individual-reviews/' + proposalId]: review({ personId: otherId }) });
    await expect(client.individualReview(proposalId)).rejects.toThrow(
      'The individual review belongs to another official or proposal.',
    );
    resources({ ['/api/v3/resources/consultations/' + consultationId]: consultation({ proposalId: otherId }) });
    await expect(client.individualReview(proposalId)).rejects.toThrow(
      'The consultation belongs to a different review.',
    );
    resources({ ['/api/v3/resources/cases/' + caseId]: caseRecord({ caseRevision: '2' }) });
    await expect(client.individualReview(proposalId)).rejects.toThrow(
      'The case changed while loading the individual review.',
    );
  });

  it('does not read consultations beyond the limit', async () => {
    resources({ ['/api/v3/resources/individual-reviews/' + proposalId]: review({ state: 'CONSULTATION_LIMIT' }) });
    await expect((await open()).individualReview(proposalId)).resolves.toMatchObject({ advice: [] });
    expect(desk.calls()).not.toContain('GET /api/v3/resources/consultations/' + consultationId);
  });
});

describe('BallotDeskClient case procedures', () => {
  const deskActions = (extra: Record<string, unknown> = {}) => ({
    routePolicyIds: [],
    canLink: false,
    referralAuthorities: [],
    canCloseHandover: false,
    noticeIds: [],
    applicationBarrierId: null,
    ...extra,
  });
  const view = (extra: Record<string, unknown> = {}) => caseRecord({ deskActions: deskActions(extra) });
  const appealActions = {
    appealReview: {
      decisionId,
      decisionRevision: '2',
      issuedManifestDigest: digestOf('a'),
      appealPolicyId: policyId,
      admissibilityAuthorityPolicyId: policyId,
      ordinaryAppealAllowed: true,
      finalityRuleRefs: [],
    },
    appealSource: {
      caseId: otherId,
      receiptNumber: otherId,
      deadlinePolicy: null,
      service: { statusRevision: '1', noticeState: null, noticeIds: [noticeId] },
    },
  };
  const notice = (extra: Record<string, unknown> = {}) => ({
    noticeId,
    caseId: otherId,
    decisionId,
    channel: 'PERSONAL',
    purpose: 'DECISION',
    recipientRefs: [],
    servedContentDigest: digestOf('b'),
    fact: time(),
    ...extra,
  });
  const casePath = '/api/v3/resources/cases/' + caseId + '?deskActions=1';
  const request = (extra: Partial<ProcedureRequest> = {}): ProcedureRequest => ({
    commandId,
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
    targetId: caseId,
    action: {
      operation: 'LinkCases',
      payload: { caseIds: [caseId, otherId], relation: 'SAME_INCIDENT', reason: 'Same incident' },
    },
    ...extra,
  });

  it('reads a case with its desk actions and refuses a case of another meet', async () => {
    const client = await open();
    resources({ [casePath]: view() });
    await expect(client.procedure(caseId)).resolves.toMatchObject({ caseId, deskActions: { canLink: false } });
    resources({ [casePath]: { ...view(), scope: scope({ meetId: otherId }) } });
    await expect(client.procedure(caseId)).rejects.toThrow('The returned case belongs to another desk.');
  });

  it('adds the selected notice of the decision under appeal', async () => {
    const client = await open();
    resources({ [casePath]: view(appealActions), ['/api/v3/resources/notices/' + noticeId]: notice() });
    await expect(client.procedure(caseId, noticeId)).resolves.toMatchObject({
      selectedAppealNotice: { noticeId, decisionId },
    });
    await expect(client.procedure(caseId, otherId)).rejects.toThrow(
      'This notice is unavailable for the selected appeal.',
    );
    resources({ [casePath]: view(appealActions), ['/api/v3/resources/notices/' + noticeId]: notice({ caseId }) });
    await expect(client.procedure(caseId, noticeId)).rejects.toThrow(
      'The notice does not match the decision under review.',
    );
  });

  it('records a procedure action as a command of the targeted case', async () => {
    desk.node.serve(() => ({ json: ack('LinkCases', caseId, caseRef()) }));
    const value = request();
    await expect((await open()).recordProcedure(value)).resolves.toBe(caseId);
    expect(desk.node.requests[0]!.body).toEqual({
      ...value.action,
      commandId,
      targetId: caseId,
      expiresAt: value.expiresAt,
      schemaVersion: '3.0',
      workspaceId,
    });
  });

  it('refuses an action for another case and an acknowledgement of another case', async () => {
    const client = await open();
    await expect(client.recordProcedure(request({ targetId: proposalId }))).rejects.toThrow(
      'The operation targets another case.',
    );
    desk.node.serve(() => ({ json: ack('LinkCases', caseId, caseRef(otherId)) }));
    await expect(client.recordProcedure(request())).rejects.toThrow('The acknowledgement belongs to another case.');
  });

  it('reports a declined procedure command with its code', async () => {
    const client = await open();
    desk.node.serve(() => problem(409, 'CASE_REVISION_MISMATCH'));
    await expect(client.recordProcedure(request())).rejects.toThrow(
      'The Node declined the case operation (CASE_REVISION_MISMATCH).',
    );
    // An uncertain outcome is not a refusal: the operator checks the saved record.
    desk.node.serve(() => problem(503, 'STORAGE_FAULT'));
    await expect(client.recordProcedure(request())).rejects.toThrow(
      'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage is restored.',
    );
    desk.node.serve(() => problem(412, 'PROFILE_CHANGED'));
    await expect(client.recordProcedure(request())).rejects.toThrow(
      'The records desk profile changed. Reconnect and review the filing again.',
    );
  });
});

describe('BallotDeskClient decisions and ballots', () => {
  const issue = () => ({
    context: { ...desk.context(), personId },
    commandId,
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
    caseId,
    proposalId,
    proposalDigest: proposal.proposalDigest,
    expectedCaseRevision: '1',
    policyId,
    policyRevision: '1',
    appointmentId,
    generation: '1',
    consultationIds: [consultationId],
  });

  it('issues an individual decision under the selected appointment', async () => {
    desk.node.serve(() => ({ json: ack('IssueDecision', caseId, ref('decisions', 'DecisionRecord', commandId)) }));
    const value = issue();
    await expect((await open()).issueIndividual(value)).resolves.toBe(commandId);
    expect(desk.node.requests[0]!.body).toEqual({
      schemaVersion: '3.0',
      workspaceId,
      commandId,
      targetId: caseId,
      expiresAt: value.expiresAt,
      operation: 'IssueDecision',
      payload: {
        proposalId,
        proposalDigest: proposal.proposalDigest,
        expectedCaseRevision: '1',
        expectedDecisionHeadId: null,
        authority: {
          policyId,
          policyRevision: '1',
          appointmentIds: [appointmentId],
          individualAppointmentGeneration: '1',
          panelSnapshotId: null,
          ballotIds: [],
          castingVoteId: null,
          consultationIds: [consultationId],
          externalVerificationId: null,
        },
      },
    });
  });

  it('reports a declined decision and an acknowledgement of another decision', async () => {
    const client = await open();
    desk.node.serve(() => problem(409, 'CASE_REVISION_MISMATCH'));
    await expect(client.issueIndividual(issue())).rejects.toThrow(
      'The Node declined this decision (CASE_REVISION_MISMATCH). Reload the proposal to review its current state.',
    );
    desk.node.serve(() => problem(503, 'STORAGE_FAULT'));
    await expect(client.issueIndividual(issue())).rejects.toThrow(
      'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage is restored.',
    );
    desk.node.serve(() => problem(412, 'PROFILE_CHANGED'));
    await expect(client.issueIndividual(issue())).rejects.toThrow(
      'The records desk profile changed. Reconnect and review the filing again.',
    );
    desk.node.serve(() => problem(403, 'ACCESS_DENIED'));
    await expect(client.issueIndividual(issue())).rejects.toThrow(
      'Check the enrollment for this certificate and account before retrying.',
    );
    desk.node.serve(() => ({ json: ack('IssueDecision', caseId, ref('decisions', 'DecisionRecord', otherId)) }));
    await expect(client.issueIndividual(issue())).rejects.toThrow(
      'The decision acknowledgement does not match this review.',
    );
  });

  const ballotId = '00000000-0000-4000-8000-000000000038';
  const command = () => ({
    context: { ...desk.context(), personId },
    commandId,
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
    pins,
  });

  it('casts a ballot on the pinned hearing with the requested command and ballot identity', async () => {
    desk.node.serve(() => ({
      json: ack('RecordBallot', caseId, ref('deliberations', 'Deliberation', proposalId)),
    }));
    const request = { ...command(), ballotId, choice: 'YES' as const, replacesBallotId: null };
    await expect((await open()).vote(request)).resolves.toBe(ballotId);
    expect(desk.node.requests[0]!.body).toEqual({
      schemaVersion: '3.0',
      commandId,
      workspaceId,
      targetId: caseId,
      expiresAt: request.expiresAt,
      operation: 'RecordBallot',
      payload: {
        ballot: {
          ballotId,
          panelId,
          panelRevision: '1',
          decisionProposalDigest: proposal.proposalDigest,
          evidenceCutDigest: cut.cutDigest,
          choice: 'YES',
          replacesBallotId: null,
          comment: null,
        },
      },
    });
  });

  it('closes voting on the pinned ballot revision', async () => {
    desk.node.serve(() => ({ json: ack('CloseBallot', caseId, ref('ballot-cuts', 'BallotCut', commandId)) }));
    await expect((await open()).close({ ...command(), outstandingReason: 'Absent member' })).resolves.toBe(commandId);
    expect(desk.node.requests[0]!.body).toMatchObject({
      commandId,
      operation: 'CloseBallot',
      payload: {
        proposalId,
        panelId,
        panelRevision: '1',
        proposalDigest: proposal.proposalDigest,
        evidenceCutDigest: cut.cutDigest,
        expectedBallotRevision: '0',
        outstandingReason: 'Absent member',
      },
    });
  });

  it('sends the same vote or closure request again as the same command, so the Node replays its result', async () => {
    const client = await open();
    const vote = { ...command(), ballotId, choice: 'NO' as const, replacesBallotId: null };
    const close = command();
    desk.node.serve(({ body }) => {
      const { operation } = body as { operation: string };
      return operation === 'RecordBallot'
        ? { json: ack(operation, caseId, ref('deliberations', 'Deliberation', proposalId)) }
        : { json: ack(operation, caseId, ref('ballot-cuts', 'BallotCut', commandId)) };
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      await client.vote(vote);
      await client.close(close);
    }
    const sent = desk.node.requests.map((request) => JSON.stringify(request.body));
    expect(sent).toHaveLength(4);
    expect(sent[2]).toBe(sent[0]);
    expect(sent[3]).toBe(sent[1]);
  });

  it('reports a ballot conflict and an acknowledgement of another hearing or command', async () => {
    const client = await open();
    const vote = () => client.vote({ ...command(), ballotId, choice: 'NO', replacesBallotId: null });
    desk.node.serve(() => problem(409, 'BALLOT_REPLACEMENT_DENIED'));
    await expect(vote()).rejects.toThrow('The hearing changed or its voting requirements were not met.');
    desk.node.serve(() => problem(503, 'STORAGE_FAULT'));
    await expect(vote()).rejects.toThrow(
      'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage is restored.',
    );
    desk.node.serve(() => ({
      json: ack('RecordBallot', caseId, ref('deliberations', 'Deliberation', proposalId), otherId),
    }));
    await expect(vote()).rejects.toThrow('The acknowledgement does not match this command.');
    desk.node.serve(() => ({ json: ack('RecordBallot', caseId, ref('deliberations', 'Deliberation', otherId)) }));
    await expect(vote()).rejects.toThrow('The Node returned a different hearing.');
  });
});
