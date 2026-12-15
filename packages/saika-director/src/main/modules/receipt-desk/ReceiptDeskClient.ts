// SPDX-License-Identifier: MIT
import type * as v3 from '@sasakiuri/saika-protocol/v3';
import type {
  RecordCaseReceiptCommand,
  RecordAppealReceiptCommand,
  RecordPartySubmissionCommand,
} from '@sasakiuri/saika-protocol/v3';
import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';
import { z } from 'zod';
import { filedRosterRuling } from '@/shared/ipc/contracts/teamRosterRequest.schema';
import { readsWire, wireCounter, wireDigest } from '@/shared/ipc/contracts/wire.schema';
import {
  deskReceipt,
  originalReceipt,
  externalDecisionEvidence,
  receiptDeskId,
  receiptSummary,
  partyRecord,
  type PartyCommand,
  type PartyResult,
  type DeskContext,
  type DeskReceipt,
  type DeskReceiptCommand,
} from '@/shared/ipc/contracts/receiptDesk.contract';

import { DeskConnection, NodeProblem, resourceRef } from './DeskConnection';
const resource = resourceRef('cases', 'ProcedureCase');
const ledgerRef = resourceRef('ledger-outcomes', 'LedgerOutcome');
const page = z.object({ items: z.array(resource).max(8), next: receiptDeskId.nullable() });
const ledgerPage = page.extend({ items: z.array(ledgerRef).max(8) });
/** The receipt desk follows ledger outcomes that relate to cases only. */
const ledgerOutcome = readsWire<v3.LedgerOutcome, 'relatedRefs'>()(
  z.object({
    resourceId: receiptDeskId,
    resourceKind: z.string(),
    revision: wireCounter,
    recordDigest: wireDigest,
    state: z.string(),
    relatedRefs: z.array(resource),
  }),
);
const acknowledgement = z.object({
  commandId: receiptDeskId,
  targetId: receiptDeskId,
  operation: z.enum(['RecordCaseReceipt', 'RecordAppealReceipt']),
  phase: z.literal('COMMITTED'),
  resultRef: resource,
});
const submissionAck = acknowledgement.extend({ operation: z.literal('RecordPartySubmission'), resultRef: ledgerRef });
export class ReceiptDeskClient {
  private constructor(private readonly connection: DeskConnection) {}
  get context() {
    return this.connection.context;
  }
  static async open(filename: string, actorId: string, expected?: DeskContext) {
    return new ReceiptDeskClient(await DeskConnection.open(filename, actorId, expected));
  }
  async status() {
    const result = await this.connection.capabilities();
    return {
      context: { ...this.context, profileId: result.profileId },
      profileId: result.profileId,
      mode: result.mode,
      canLinkAppeal: result.mode === 'ACTIVE' && result.supportedCommands.includes('RecordAppealReceipt'),
      canReceive: result.mode === 'ACTIVE' && result.supportedCommands.includes('RecordCaseReceipt'),
      canRecordSubmission: result.mode === 'ACTIVE' && result.supportedCommands.includes('RecordPartySubmission'),
    };
  }
  async list(after: string | null) {
    const result = page.parse(
      await this.connection.exchange(
        '/api/v3/resources/cases?limit=8' + (after ? '&after=' + encodeURIComponent(after) : ''),
      ),
    );
    const items = await Promise.all(result.items.map(async (ref) => receiptSummary.parse(await this.get(ref.id))));
    return { items, next: result.next };
  }
  get(id: string) {
    return this.read(id, deskReceipt);
  }
  original(id: string) {
    return this.read(id, originalReceipt, '1');
  }
  private async read<T extends DeskReceipt>(id: string, schema: z.ZodType<T>, revision?: '1') {
    const path = '/api/v3/resources/cases/' + encodeURIComponent(id) + (revision ? '?revision=1' : '');
    const result = schema.parse(readClerkAttribution(await this.connection.exchange(path), 'enteredBy'));
    if (
      result.caseId !== id ||
      result.scope.meetId !== this.context.meetId ||
      result.enteredByPrincipalId !== this.context.principalId
    )
      throw new Error('The Node returned a receipt outside this desk.');
    return result;
  }
  async receive({ commandId, expiresAt, payload }: DeskReceiptCommand) {
    if (payload.scope.meetId !== this.context.meetId) throw new Error('The receipt is for a different meet.');
    if (Date.parse(expiresAt) > Date.now() + 60_000)
      throw new Error('A filing request is valid for at most one minute.');
    const { appealedDecisionId, facts, caseKind, ...common } = payload;
    if (appealedDecisionId && caseKind !== 'APPEAL')
      throw new Error('Only an appeal can identify a decision under review.');
    const envelope = {
      schemaVersion: '3.0' as const,
      workspaceId: this.context.workspaceId,
      commandId,
      targetId: payload.caseId,
      expiresAt,
    };
    const command: RecordCaseReceiptCommand | RecordAppealReceiptCommand = appealedDecisionId
      ? {
          ...envelope,
          operation: 'RecordAppealReceipt',
          payload: { ...common, grounds: facts, targetDecisionId: appealedDecisionId },
        }
      : { ...envelope, operation: 'RecordCaseReceipt', payload: { ...common, caseKind, facts } };
    let response: unknown;
    try {
      response = await this.connection.exchange('/api/v3/commands', command);
    } catch (error) {
      if (error instanceof NodeProblem && error.status === 410 && error.code === 'COMMAND_EXPIRED')
        throw new Error(
          'The filing request expired. Look up this filing, or use Edit original draft to submit it again.',
        );
      throw error;
    }
    const ack = acknowledgement.parse(response);
    if (
      ack.operation !== command.operation ||
      ack.commandId !== command.commandId ||
      ack.targetId !== payload.caseId ||
      ack.resultRef.id !== payload.caseId
    )
      throw new Error('The Node returned a different receipt acknowledgement.');
    return payload.caseId;
  }

  async history(caseId: string, after: string | null) {
    const query = new URLSearchParams({ caseId, limit: '8' });
    if (after) query.set('after', after);
    const refs = ledgerPage.parse(await this.connection.exchange('/api/v3/resources/ledger-outcomes?' + query));
    const entries = await Promise.all(refs.items.map((ref) => this.historyEntry(caseId, ref.id)));
    return { items: entries.filter((entry) => entry !== null), next: refs.next };
  }

  private async historyEntry(caseId: string, entryId: string) {
    const outcome = ledgerOutcome.parse(await this.connection.exchange('/api/v3/resources/ledger-outcomes/' + entryId));
    if (outcome.resourceId !== entryId || outcome.relatedRefs.length !== 1 || outcome.relatedRefs[0]?.id !== caseId)
      throw new Error('The Node returned a history item from a different case.');
    const external = outcome.resourceKind === 'EXTERNAL_DECISION_EVIDENCE';
    if (!external && outcome.resourceKind !== 'PARTY_SUBMISSION') return null;
    if (outcome.state !== (external ? 'UNVERIFIED_EXTERNAL_FACT' : 'RECEIVED_PENDING_REVIEW'))
      throw new Error('Unrecognized case history state.');
    const record = (external ? externalDecisionEvidence : partyRecord).parse(
      readClerkAttribution(
        await this.connection.exchange('/api/v3/blobs/' + outcome.recordDigest, undefined, outcome.recordDigest),
        'recordedBy',
      ),
    );
    if (
      record.workspaceId !== this.context.workspaceId ||
      record.caseId !== caseId ||
      record.entryId !== entryId ||
      record.recordedByPrincipalId !== this.context.principalId
    )
      throw new Error('The history item does not match the receipt desk.');
    return { revision: outcome.revision, recordDigest: outcome.recordDigest, record };
  }

  async reviewRosterCase({
    localCaseId,
    centralCaseId,
    evidenceEntryId,
    digest,
    eventId,
  }: {
    localCaseId: string;
    centralCaseId: string;
    evidenceEntryId: string | null;
    digest: string;
    eventId: string;
  }) {
    const original = await this.original(centralCaseId);
    const matchesRequest = (r: DeskReceipt) =>
      r.caseKind === 'ELIGIBILITY' &&
      r.sourceReceiptNumber === localCaseId &&
      (r.scope.coverage === 'MEET' || (r.scope.coverage === 'EVENTS' && r.scope.eventIds.includes(eventId)));
    if (!matchesRequest(original))
      throw new Error('The eligibility receipt does not identify this roster request and event.');
    let evidence = original.evidenceRefs;
    let evidenceRevision = '1';
    if (evidenceEntryId) {
      const entry = await this.historyEntry(centralCaseId, evidenceEntryId);
      if (entry?.record.operation !== 'RecordPartySubmission' || entry.record.submissionKind !== 'EVIDENCE')
        throw new Error('The selected entry is not an evidence submission for this case.');
      evidence = entry.record.evidenceRefs;
      evidenceRevision = entry.revision;
    }
    if (!evidence.some((item) => item.kind === 'DOCUMENT' && item.digest === digest))
      throw new Error('The recorded document digest does not match the filed roster request.');
    const current = await this.get(centralCaseId);
    if (
      !matchesRequest(current) ||
      original.receiptNumber !== current.receiptNumber ||
      BigInt(current.caseRevision) < BigInt(evidenceRevision)
    )
      throw new Error('The current receipt does not cover the verified filing.');
    const { caseId, receiptNumber, caseRevision, lifecycle, admissibility, decisionHeadId, closureRecord } = current;
    return {
      caseId,
      receiptNumber,
      caseRevision,
      lifecycle,
      admissibility,
      decisionHeadId,
      closureRecord,
      documentDigest: digest,
      originalReceiptDigest: original.caseDigest,
      evidenceEntryId,
      checkedAt: new Date().toISOString(),
    };
  }

  async approvedRoster(original: Awaited<ReturnType<ReceiptDeskClient['reviewRosterCase']>>, localCaseId: string) {
    const ruling = filedRosterRuling
      .nullable()
      .parse(
        await this.connection.exchange(
          '/api/v3/resources/cases/' + encodeURIComponent(original.caseId) + '/roster-ruling',
        ),
      );
    if (!ruling || ruling.state !== 'CURRENT' || ruling.disposition !== 'APPROVE_PROSPECTIVE_CHANGE')
      throw new Error('This case has no current, confirmed prospective roster approval.');
    if (
      ruling.workspaceId !== this.context.workspaceId ||
      ruling.meetId !== this.context.meetId ||
      ruling.caseId !== original.caseId ||
      ruling.requestId !== localCaseId ||
      original.decisionHeadId !== ruling.decisionId ||
      original.documentDigest !== ruling.documentDigest
    )
      throw new Error('The ruling differs from the verified roster receipt.');
    return ruling;
  }

  async recordSubmission(submission: PartyCommand): Promise<PartyResult> {
    const command: RecordPartySubmissionCommand = {
      ...submission,
      schemaVersion: '3.0',
      workspaceId: this.context.workspaceId,
      targetId: submission.payload.caseId,
      operation: 'RecordPartySubmission',
    };
    try {
      const ack = submissionAck.parse(await this.connection.exchange('/api/v3/commands', command));
      if (ack.commandId !== command.commandId || ack.targetId !== command.targetId)
        throw new Error('The Node returned a different submission acknowledgement.');
      return { status: 'RECORDED', entryId: ack.resultRef.id };
    } catch (error) {
      if (error instanceof NodeProblem && error.status === 409 && error.code === 'CASE_REVISION_MISMATCH')
        return { status: 'REVISION_CHANGED' };
      if (error instanceof NodeProblem && error.status === 410 && error.code === 'COMMAND_EXPIRED')
        return { status: 'EXPIRED' };
      throw error;
    }
  }
}
