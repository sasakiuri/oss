// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';
import type * as v3 from '@sasakiuri/saika-protocol/v3';
import type { RecordBallotCommand, CloseBallotCommand } from '@sasakiuri/saika-protocol/v3';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { wireDigest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';
import {
  ballotContext,
  consultation,
  individualReview,
  type IndividualIssue,
  ballotCase,
  hearingState,
  proposalDetails,
  evidenceDetails,
  type BallotRequest,
  type BallotCloseRequest,
  type BallotContext,
} from '@/shared/ipc/contracts/ballotDesk.contract';
import { receiptDeskId as id } from '@/shared/ipc/contracts/receiptDesk.contract';
import { appealNotice, procedureView, type ProcedureRequest } from '@/shared/ipc/contracts/caseProcedure.schema';
import { readsWire } from '@/shared/ipc/contracts/wire.schema';
import { DeskConnection, NodeProblem, resourceRef } from './DeskConnection';

const deliberation = resourceRef('deliberations', 'Deliberation');
const cut = resourceRef('ballot-cuts', 'BallotCut');
const page = z.object({ items: z.array(deliberation).max(8), next: id.nullable() });
const caseRef = resourceRef('cases', 'ProcedureCase');
/** A case read with `deskActions=1` carries the desk actions. */
const caseDeskView = readsWire<v3.ProcedureCase & { deskActions: v3.CaseDeskActions }>()(
  procedureView.omit({ selectedAppealNotice: true }),
);
const casePage = page.extend({ items: z.array(caseRef).max(8) });
const acknowledgement = z.object({
  operation: z.enum(['RecordBallot', 'CloseBallot']),
  phase: z.literal('COMMITTED'),
  commandId: id,
  targetId: id,
  resultRef: z.union([deliberation, cut]),
});

function verifyDigest(value: unknown, field: 'proposalDigest' | 'cutDigest') {
  const record = z.record(z.string(), z.unknown()).parse(value);
  const { [field]: claimed, ...original } = record;
  if (claimed !== wireDigest(original)) throw new Error('The contents differ from the recorded digest.');
  return value;
}

export class BallotDeskClient {
  private constructor(private readonly connection: DeskConnection) {}
  static async open(filename: string, actorId: string, expected?: BallotContext) {
    return new BallotDeskClient(await DeskConnection.open(filename, actorId, expected, true));
  }
  async status() {
    const capabilities = await this.connection.capabilities();
    return {
      context: ballotContext.parse({
        ...this.connection.context,
        profileId: capabilities.profileId,
        personId: this.connection.personId,
      }),
      mode: capabilities.mode,
    };
  }
  async cases(after: string | null) {
    const data = casePage.parse(
      await this.connection.exchange('/api/v3/resources/cases?limit=8' + (after ? '&after=' + after : '')),
    );
    return { items: data.items.map((ref) => ref.id), next: data.next };
  }
  async procedure(caseId: string, noticeId?: string) {
    const record = caseDeskView.parse(
      await this.connection.exchange('/api/v3/resources/cases/' + caseId + '?deskActions=1'),
    );
    if (record.caseId !== caseId || record.scope.meetId !== this.connection.context.meetId)
      throw new Error('The returned case belongs to another desk.');
    if (!noticeId) return record;
    const { appealReview, appealSource } = record.deskActions;
    if (!appealReview || !appealSource?.service?.noticeIds.includes(noticeId))
      throw new Error('This notice is unavailable for the selected appeal.');
    const notice = appealNotice.parse(await this.connection.exchange('/api/v3/resources/notices/' + noticeId));
    if (
      notice.noticeId !== noticeId ||
      notice.caseId !== appealSource.caseId ||
      notice.decisionId !== appealReview.decisionId ||
      (notice.service && notice.service.decisionRevision !== appealReview.decisionRevision)
    )
      throw new Error('The notice does not match the decision under review.');
    return { ...record, selectedAppealNotice: notice };
  }
  async recordProcedure({ commandId, targetId, expiresAt, action }: ProcedureRequest) {
    const target =
      action.operation === 'LinkCases' ? action.payload.caseIds.includes(targetId) : action.payload.caseId === targetId;
    if (!target) throw new Error('The operation targets another case.');
    const command = {
      ...action,
      commandId,
      targetId,
      expiresAt,
      schemaVersion: '3.0' as const,
      workspaceId: this.connection.context.workspaceId,
    };
    let response: unknown;
    try {
      response = await this.connection.exchange('/api/v3/commands', command);
    } catch (error) {
      if (error instanceof NodeProblem && error.code !== 'PROFILE_CHANGED')
        throw new Error('The Node declined the case operation (' + error.code + ').');
      throw error;
    }
    const ack = z
      .object({
        commandId: id,
        targetId: id,
        phase: z.literal('COMMITTED'),
        operation: z.literal(action.operation),
        resultRef: caseRef,
      })
      .parse(response);
    if (ack.commandId !== commandId || ack.targetId !== targetId || ack.resultRef.id !== targetId)
      throw new Error('The acknowledgement belongs to another case.');
    return targetId;
  }
  private async state(proposalId: string) {
    const value = hearingState.parse(await this.connection.exchange('/api/v3/resources/deliberations/' + proposalId));
    if (value.proposalId !== proposalId || value.viewer.personId !== this.connection.personId)
      throw new Error('The hearing belongs to another proposal or voter.');
    return value;
  }
  async list(after: string | null) {
    const refs = page.parse(
      await this.connection.exchange('/api/v3/resources/deliberations?limit=8' + (after ? '&after=' + after : '')),
    );
    const items = await Promise.all(
      refs.items.map(async (ref) => {
        const { proposalId, caseId, closedCutId } = await this.state(ref.id);
        return { proposalId, caseId, closedCutId };
      }),
    );
    return { items, next: refs.next };
  }
  private proposal(id: string) {
    return this.connection
      .exchange('/api/v3/resources/decision-proposals/' + id)
      .then((value) => proposalDetails.parse(verifyDigest(value, 'proposalDigest')));
  }
  private async materials(
    hearing: { proposalId: string; caseId: string; proposalDigest: string; evidenceCutDigest: string },
    proposal: z.infer<typeof proposalDetails>,
  ) {
    const targets = new Map(proposal.affectedTargets.map((target) => [target.targetId, target]));
    if (
      proposal.proposalId !== hearing.proposalId ||
      proposal.caseId !== hearing.caseId ||
      proposal.scope.meetId !== this.connection.context.meetId ||
      proposal.proposalDigest !== hearing.proposalDigest ||
      proposal.evidenceCutDigest !== hearing.evidenceCutDigest ||
      targets.size !== proposal.affectedTargets.length ||
      new Set(proposal.effects.map((e) => e.target.targetId)).size !== targets.size ||
      proposal.effects.some(
        (e) =>
          !isDeepStrictEqual(e.target, targets.get(e.target.targetId)) ||
          (e.kind === 'AUTHORIZE_RECONSIDERATION'
            ? e.target.targetId === hearing.caseId
            : e.target.targetKind === 'PROCEDURE' && e.target.targetId !== hearing.caseId),
      )
    )
      throw new Error('The decision proposal does not match this hearing.');
    const [filing, evidence] = await Promise.all([
      this.connection.exchange('/api/v3/resources/cases/' + hearing.caseId).then((value) => ballotCase.parse(value)),
      this.connection
        .exchange('/api/v3/resources/evidence-cuts/' + proposal.evidenceCutId)
        .then((value) => evidenceDetails.parse(verifyDigest(value, 'cutDigest'))),
    ]);
    if (
      filing.caseId !== hearing.caseId ||
      !isDeepStrictEqual(filing.scope, proposal.scope) ||
      evidence.caseId !== hearing.caseId ||
      evidence.cutId !== proposal.evidenceCutId ||
      evidence.cutDigest !== hearing.evidenceCutDigest ||
      evidence.caseRevision !== proposal.expectedCaseRevision
    )
      throw new Error('The selected case and evidence do not match the proposal.');
    return { proposal, filing, evidence };
  }
  async get(id: string) {
    const [hearing, proposal] = await Promise.all([this.state(id), this.proposal(id)]);
    return { hearing, ...(await this.materials(hearing, proposal)) };
  }
  async individualProposals(after: string | null) {
    const refs = page
      .extend({ items: z.array(resourceRef('individual-reviews', 'IndividualReview')).max(8) })
      .parse(
        await this.connection.exchange(
          '/api/v3/resources/individual-reviews?limit=8' + (after ? '&after=' + after : ''),
        ),
      );
    return { items: refs.items.map((ref) => ref.id), next: refs.next };
  }
  async individualReview(proposalId: string) {
    const [review, proposal] = await Promise.all([
      this.connection
        .exchange('/api/v3/resources/individual-reviews/' + proposalId)
        .then((value) => individualReview.parse(value)),
      this.proposal(proposalId),
    ]);
    if (review.proposalId !== proposalId || review.personId !== this.connection.personId)
      throw new Error('The individual review belongs to another official or proposal.');
    const [materials, advice] = await Promise.all([
      this.materials(review, proposal),
      Promise.all(
        (review.state === 'CONSULTATION_LIMIT' ? [] : review.consultationIds).map(async (id) => {
          const item = consultation.parse(await this.connection.exchange('/api/v3/resources/consultations/' + id));
          if (
            item.consultationId !== id ||
            item.proposalId !== proposalId ||
            item.caseId !== review.caseId ||
            item.proposalDigest !== review.proposalDigest ||
            item.evidenceCutDigest !== review.evidenceCutDigest
          )
            throw new Error('The consultation belongs to a different review.');
          return item;
        }),
      ),
    ]);
    if (review.state === 'READY' && materials.filing.caseRevision !== proposal.expectedCaseRevision)
      throw new Error('The case changed while loading the individual review.');
    return { review, advice, ...materials };
  }
  async issueIndividual(input: IndividualIssue) {
    const {
      commandId,
      caseId,
      expiresAt,
      proposalId,
      proposalDigest,
      expectedCaseRevision,
      policyId,
      policyRevision,
      appointmentId,
      generation,
      consultationIds,
    } = input;
    const reply = await this.connection
      .exchange('/api/v3/commands', {
        schemaVersion: '3.0',
        workspaceId: this.connection.context.workspaceId,
        commandId,
        targetId: caseId,
        expiresAt,
        operation: 'IssueDecision',
        payload: {
          proposalId,
          proposalDigest,
          expectedCaseRevision,
          expectedDecisionHeadId: input.expectedDecisionHeadId ?? null,
          authority: {
            policyId,
            policyRevision,
            appointmentIds: [appointmentId],
            individualAppointmentGeneration: generation,
            panelSnapshotId: null,
            ballotIds: [],
            castingVoteId: null,
            consultationIds,
            externalVerificationId: null,
          },
        },
      })
      .catch((error: unknown) => {
        if (error instanceof NodeProblem)
          throw new Error(
            'The Node declined this decision (' + error.code + '). Reload the proposal to review its current state.',
          );
        throw error;
      });
    const ack = z
      .object({
        commandId: id,
        targetId: id,
        phase: z.literal('COMMITTED'),
        operation: z.literal('IssueDecision'),
        resultRef: resourceRef('decisions', 'DecisionRecord'),
      })
      .parse(reply);
    if (ack.commandId !== commandId || ack.targetId !== caseId || ack.resultRef.id !== commandId)
      throw new Error('The decision acknowledgement does not match this review.');
    return ack.resultRef.id;
  }
  private async submit(operation: RecordBallotCommand | CloseBallotCommand) {
    let response: unknown;
    try {
      response = await this.connection.exchange('/api/v3/commands', operation);
    } catch (error) {
      if (error instanceof NodeProblem && error.status === 409)
        throw new Error('The hearing changed or its voting requirements were not met.');
      throw error;
    }
    const ack = acknowledgement.parse(response);
    if (
      ack.commandId !== operation.commandId ||
      ack.targetId !== operation.targetId ||
      ack.operation !== operation.operation
    )
      throw new Error('The acknowledgement does not match this command.');
    return ack.resultRef;
  }
  private envelope(caseId: string) {
    return {
      schemaVersion: '3.0' as const,
      commandId: randomUUID(),
      workspaceId: this.connection.context.workspaceId,
      targetId: caseId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
  }
  async vote({ pins, choice, replacesBallotId }: BallotRequest) {
    const ballotId = randomUUID();
    const ref = await this.submit({
      ...this.envelope(pins.caseId),
      operation: 'RecordBallot',
      payload: {
        ballot: {
          ballotId,
          panelId: pins.panelId,
          panelRevision: pins.panelRevision,
          decisionProposalDigest: pins.proposalDigest,
          evidenceCutDigest: pins.evidenceCutDigest,
          choice,
          replacesBallotId,
          comment: null,
        },
      },
    });
    if (ref.kind !== 'deliberations' || ref.id !== pins.proposalId)
      throw new Error('The Node returned a different hearing.');
    return ballotId;
  }
  async close({ pins, outstandingReason }: BallotCloseRequest) {
    const command = {
      ...this.envelope(pins.caseId),
      operation: 'CloseBallot' as const,
      payload: {
        proposalId: pins.proposalId,
        panelId: pins.panelId,
        panelRevision: pins.panelRevision,
        proposalDigest: pins.proposalDigest,
        evidenceCutDigest: pins.evidenceCutDigest,
        expectedBallotRevision: pins.ballotRevision,
        ...(outstandingReason ? { outstandingReason } : {}),
      },
    };
    const ref = await this.submit(command);
    if (ref.kind !== 'ballot-cuts' || ref.id !== command.commandId)
      throw new Error('The Node returned a different closure.');
    return ref.id;
  }
}
