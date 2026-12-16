// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { PartySubmissions } from '@/renderer/presentation/features/receipt-desk/PartySubmissions';
import type {
  DeskReceipt,
  DeskSession,
  PartyCommand,
  ReceiptHistoryEntry,
} from '@/shared/ipc/contracts/receiptDesk.contract';

const service = vi.hoisted(() => ({ get: vi.fn(), history: vi.fn(), recordSubmission: vi.fn() }));
vi.mock('@/renderer/services', () => ({ receiptDeskService: service }));
const id = '11111111-1111-4111-8111-111111111111';
const party = '22222222-2222-4222-8222-222222222222';
const context = { origin: 'https://local.test', principalId: id, meetId: id, workspaceId: id };
const session: DeskSession = {
  context,
  profileId: id,
  canReceive: true,
  canLinkAppeal: true,
  canRecordSubmission: true,
  mode: 'ACTIVE',
  expiresAt: new Date(Date.now() + 60000).toISOString(),
};
function setup(caseRevision = '1', access = session) {
  const receipt = { caseId: id, caseRevision } as DeskReceipt;
  render(<PartySubmissions session={access} receipt={receipt} />);
}
const success = <T,>(data: T) => ({ success: true, data });
function fill(text: string, kind: string) {
  fireEvent.change(screen.getByLabelText('Party ID'), { target: { value: party } });
  fireEvent.change(screen.getByLabelText('Submission kind'), { target: { value: kind } });
  fireEvent.change(screen.getByLabelText('Submission text'), { target: { value: text } });
}
function historyEntry(submission: PartyCommand, revision: string): ReceiptHistoryEntry {
  return {
    revision,
    recordDigest: 'sha256:' + '0'.repeat(64),
    record: {
      ...submission.payload,
      workspaceId: id,
      entryId: submission.commandId,
      recordedByPrincipalId: id,
      recordedByPersonId: null,
      enteredAt: new Date().toISOString(),
      operation: 'RecordPartySubmission',
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  service.get.mockResolvedValue(success({ caseId: id, caseRevision: '2' }));
  service.history.mockResolvedValue(success({ items: [], next: null }));
});
it('keeps the same command, original time and facts on retries and suppresses double submission', async () => {
  setup();
  fill('Request to withdraw', 'WITHDRAWAL_REQUEST');
  let rejectFirst: ((reason: Error) => void) | undefined;
  service.recordSubmission.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      rejectFirst = reject;
    }),
  );
  const button = screen.getByRole('button', { name: 'Record submission' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(service.recordSubmission).toHaveBeenCalledTimes(1);
  const original = service.recordSubmission.mock.calls[0]![0].submission as PartyCommand;
  expect(original.payload).toMatchObject({
    expectedCaseRevision: '1',
    partyId: party,
    caseId: id,
    submissionKind: 'WITHDRAWAL_REQUEST',
    text: 'Request to withdraw',
  });
  rejectFirst!(new Error('Connection interrupted'));
  await screen.findByText('Connection interrupted');
  service.recordSubmission.mockResolvedValueOnce(success({ status: 'RECORDED', entryId: original.commandId }));
  service.history.mockResolvedValueOnce(success({ items: [historyEntry(original, '2')], next: null }));
  fireEvent.click(screen.getByRole('button', { name: 'Retry original submission' }));
  await screen.findByText('Request to withdraw');
  expect(service.recordSubmission.mock.calls[1]![0].submission).toEqual(original);
  expect(screen.getByText(/WITHDRAWAL REQUEST · Pending review/)).toBeInTheDocument();
  expect(screen.getByText('Entry account ' + id + ' · Entry clerk (person) Not recorded')).toBeInTheDocument();
});
it('preserves the draft and requires an explicit retry after the newer revision has been reviewed', async () => {
  setup();
  fill('Response from a party', 'RESPONSE');
  service.recordSubmission.mockResolvedValueOnce(success({ status: 'REVISION_CHANGED' }));
  service.history
    .mockResolvedValueOnce(success({ items: [], next: party }))
    .mockResolvedValueOnce(success({ items: [], next: null }));
  fireEvent.click(screen.getByRole('button', { name: 'Record submission' }));
  const retry = await screen.findByRole('button', { name: 'Record against revision 2' });
  expect(retry).toBeDisabled();
  expect(screen.getByLabelText('Submission text')).toHaveValue('Response from a party');
  fireEvent.click(screen.getByRole('button', { name: 'Load more history' }));
  await waitFor(() => expect(retry).toBeEnabled());
  expect(service.recordSubmission).toHaveBeenCalledTimes(1);
  const first = service.recordSubmission.mock.calls[0]![0].submission as PartyCommand;
  service.recordSubmission.mockResolvedValueOnce(success({ status: 'RECORDED', entryId: id }));
  fireEvent.click(retry);
  await screen.findByText('Submission recorded for review.');
  const updated = service.recordSubmission.mock.calls[1]![0].submission as PartyCommand;
  expect(updated.commandId).not.toBe(first.commandId);
  expect(updated.payload).toEqual({ ...first.payload, expectedCaseRevision: '2' });
});
it('allows history only in recovery', async () => {
  setup('2', { ...session, mode: 'RECOVERY', canRecordSubmission: false, canReceive: false });
  await screen.findByText('No entries on this page.');
  expect(service.history).toHaveBeenCalledWith({ context, caseId: id, after: null });
  expect(screen.queryByRole('button', { name: 'Record submission' })).toBeNull();
});

it('shows contradictory accounts of an external decision as separate unverified evidence in recovery', async () => {
  const claimedAt = '2026-12-01T03:00:00Z';
  const entries = ['The request was granted.', 'The request was deferred.'].map((summary, index) => ({
    revision: String(index + 2),
    recordDigest: 'sha256:' + String(index + 3).repeat(64),
    record: {
      operation: 'RecordExternalDecisionEvidence',
      workspaceId: id,
      caseId: id,
      entryId: index ? party : id,
      recordedByPrincipalId: id,
      recordedByPersonId: null,
      enteredAt: '2026-12-01T05:00:00Z',
      summary,
      claimedDeciders: [party],
      claimedDecisionTime: {
        occurredAt: index ? null : claimedAt,
        recordedAt: claimedAt,
        ...(index === 1 && {
          recordedSource: { localTime: '2026-12-01T12:00', timeZone: 'Asia/Tokyo', offset: '+09:00' },
        }),
        basis: 'DOCUMENT',
        uncertaintyMs: null,
        evidenceRefs: [],
      },
      documentDigest: 'sha256:' + String(index + 1).repeat(64),
    },
  }));
  service.history.mockResolvedValue(success({ items: entries, next: null }));
  setup('3', { ...session, mode: 'RECOVERY', canRecordSubmission: false });
  for (const { record } of entries) {
    expect(await screen.findByText(record.summary)).toBeInTheDocument();
    expect(screen.getByText('Source document ' + record.documentDigest)).toBeInTheDocument();
  }
  expect(screen.getAllByText(/External decision evidence · Unverified/)).toHaveLength(2);
  expect(
    screen.getByText('Time evidence DOCUMENT · Recorded ' + claimedAt + ' · 2026-12-01T12:00+09:00 (Asia/Tokyo)'),
  ).toBeInTheDocument();
  expect(screen.getByText('Reported decision time Unknown')).toBeInTheDocument();
  expect(screen.getByText('Reported decision time ' + claimedAt)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Record submission' })).toBeNull();
});

it('shows the information shared, opportunity to respond and authority for a documented refusal', async () => {
  const ruleRef = {
    documentId: id,
    documentDigest: 'sha256:' + '1'.repeat(64),
    edition: 'Office 2026',
    clause: '4.1',
    applicabilityId: party,
    verification: 'EVENT_ADOPTED' as const,
  };
  const heldAt = '2026-11-14T12:00:00Z';
  const entry = historyEntry(
    {
      commandId: id,
      expiresAt: heldAt,
      payload: {
        caseId: id,
        expectedCaseRevision: '1',
        partyId: party,
        submissionKind: 'RESPONSE',
        text: 'The party responded in writing.',
        evidenceRefs: [{ kind: 'DOCUMENT', digest: ruleRef.documentDigest }],
        received: { occurredAt: heldAt, recordedAt: heldAt, uncertaintyMs: null, basis: 'DOCUMENT', evidenceRefs: [] },
        hearing: {
          heldAt,
          ruleRef,
          mode: 'WRITTEN',
          disposition: 'RESPONDED',
          informationDisclosed: 'Redacted witness statement',
          opportunityGiven: 'Written response at the registry',
          accessRefusals: [
            {
              material: 'Private address',
              reason: 'Third-party personal information',
              authorizedByPersonId: id,
              ruleRef,
            },
          ],
        },
      },
    },
    '2',
  );
  service.history.mockResolvedValueOnce(success({ items: [entry], next: null }));
  setup('2');
  expect(await screen.findByText('Information disclosed · Redacted witness statement')).toBeInTheDocument();
  expect(screen.getByText('Opportunity to respond · Written response at the registry')).toBeInTheDocument();
  expect(
    screen.getByText(
      'Access refused · Private address · Third-party personal information · Authorized by ' +
        id +
        ' under Office 2026 4.1',
    ),
  ).toBeInTheDocument();
});

it('keeps the desk busy while the first history page of a later revision loads', async () => {
  let answer!: (page: unknown) => void;
  service.history.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  setup('2');
  expect(screen.getByRole('button', { name: 'Refresh case history' })).toBeDisabled();
  answer(success({ items: [], next: null }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh case history' })).toBeEnabled());
  expect(screen.getByText('No entries on this page.')).toBeInTheDocument();
});

it.each([
  ['a rejected value as the fallback text', 'offline', 'Could not load case history.'],
  ['an error as its message', new Error('Desk unavailable'), 'Desk unavailable'],
])('shows a failed first history page of a later revision: %s', async (_name, rejection, text) => {
  service.history.mockRejectedValueOnce(rejection);
  setup('2');
  expect(await screen.findByRole('alert')).toHaveTextContent(new RegExp(`^${text}$`));
  expect(screen.getByRole('button', { name: 'Refresh case history' })).toBeEnabled();
  expect(service.history).toHaveBeenCalledTimes(1);
});
