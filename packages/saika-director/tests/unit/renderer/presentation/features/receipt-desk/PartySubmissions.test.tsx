// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { PartySubmissions } from '@/renderer/presentation/features/receipt-desk/PartySubmissions';
import type { PartyCommand, ReceiptHistoryEntry } from '@/shared/ipc/contracts/receiptDesk.contract';
import { receiptDeskService } from '@/renderer/services';
import { ok } from '../../../../../helpers/renderer/serviceResponses';
import { context, deskSession, id, receipt } from './fixtures';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const service = vi.mocked(receiptDeskService);
const party = '22222222-2222-4222-8222-222222222222';
const session = deskSession('ACTIVE');
function setup(caseRevision = '1', access = session) {
  return render(<PartySubmissions session={access} receipt={receipt({ caseRevision })} />);
}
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
  service.get.mockResolvedValue(ok(receipt({ caseRevision: '2' })));
  service.history.mockResolvedValue(ok({ items: [], next: null }));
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
  const original = service.recordSubmission.mock.calls[0]![0].submission;
  expect(original.payload).toMatchObject({
    expectedCaseRevision: '1',
    partyId: party,
    caseId: id,
    submissionKind: 'WITHDRAWAL_REQUEST',
    text: 'Request to withdraw',
  });
  rejectFirst!(new Error('Connection interrupted'));
  await screen.findByText('Connection interrupted');
  service.recordSubmission.mockResolvedValueOnce(ok({ status: 'RECORDED', entryId: original.commandId }));
  service.history.mockResolvedValueOnce(ok({ items: [historyEntry(original, '2')], next: null }));
  fireEvent.click(screen.getByRole('button', { name: 'Retry original submission' }));
  await screen.findByText('Request to withdraw');
  expect(service.recordSubmission.mock.calls[1]![0].submission).toEqual(original);
  expect(screen.getByText(/WITHDRAWAL REQUEST · Pending review/)).toBeInTheDocument();
  expect(screen.getByText('Entry account ' + id + ' · Entry clerk (person) Not recorded')).toBeInTheDocument();
});
it('unlocks a pending submission after viewing a newer revision of the same receipt', async () => {
  const { rerender } = setup();
  let reject!: (error: Error) => void;
  service.recordSubmission.mockReturnValueOnce(
    new Promise((_resolve, fail) => {
      reject = fail;
    }),
  );
  fill('Reply from the team', 'RESPONSE');
  fireEvent.click(screen.getByRole('button', { name: 'Record submission' }));
  const original = service.recordSubmission.mock.calls[0]![0].submission;
  rerender(<PartySubmissions session={session} receipt={receipt({ caseRevision: '2' })} />);
  await waitFor(() => expect(service.history).toHaveBeenCalledOnce());
  const retry = screen.getByRole('button', { name: 'Retry original submission' });
  expect(retry).toBeDisabled();
  await act(async () => reject(new Error('Old connection failed')));
  expect(retry).toBeEnabled();
  expect(screen.queryByText('Old connection failed')).toBeNull();
  expect(screen.getByLabelText('Submission text')).toHaveValue('Reply from the team');
  service.recordSubmission.mockResolvedValueOnce(ok({ status: 'RECORDED', entryId: original.commandId }));
  fireEvent.click(retry);
  await screen.findByText('Submission recorded for review.');
  expect(service.recordSubmission.mock.calls[1]![0].submission).toEqual(original);
});
it('preserves the draft and requires an explicit retry after the newer revision has been reviewed', async () => {
  setup();
  fill('Response from a party', 'RESPONSE');
  service.recordSubmission.mockResolvedValueOnce(ok({ status: 'REVISION_CHANGED' }));
  service.history
    .mockResolvedValueOnce(ok({ items: [], next: party }))
    .mockResolvedValueOnce(ok({ items: [], next: null }));
  fireEvent.click(screen.getByRole('button', { name: 'Record submission' }));
  const retry = await screen.findByRole('button', { name: 'Record against revision 2' });
  expect(retry).toBeDisabled();
  expect(screen.getByLabelText('Submission text')).toHaveValue('Response from a party');
  fireEvent.click(screen.getByRole('button', { name: 'Load more history' }));
  await waitFor(() => expect(retry).toBeEnabled());
  expect(service.recordSubmission).toHaveBeenCalledTimes(1);
  const first = service.recordSubmission.mock.calls[0]![0].submission;
  service.recordSubmission.mockResolvedValueOnce(ok({ status: 'RECORDED', entryId: id }));
  fireEvent.click(retry);
  await screen.findByText('Submission recorded for review.');
  const updated = service.recordSubmission.mock.calls[1]![0].submission;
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
  const entries = ['The request was granted.', 'The request was deferred.'].map(
    (summary, index) =>
      ({
        revision: String(index + 2),
        recordDigest: 'sha256:' + String(index + 3).repeat(64),
        record: {
          operation: 'RecordExternalDecisionEvidence' as const,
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
            basis: 'DOCUMENT' as const,
            uncertaintyMs: null,
            evidenceRefs: [],
          },
          documentDigest: 'sha256:' + String(index + 1).repeat(64),
        },
      }) satisfies ReceiptHistoryEntry,
  );
  service.history.mockResolvedValue(ok({ items: entries, next: null }));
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
  service.history.mockResolvedValueOnce(ok({ items: [entry], next: null }));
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
  let answer!: (page: Awaited<ReturnType<typeof service.history>>) => void;
  service.history.mockReturnValueOnce(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  setup('2');
  expect(screen.getByRole('button', { name: 'Refresh case history' })).toBeDisabled();
  answer(ok({ items: [], next: null }));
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
