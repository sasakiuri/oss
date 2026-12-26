// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { CaseProcedures } from '@/renderer/presentation/features/ballot-desk/CaseProcedures';
import { ballotDeskService } from '@/renderer/services';
import { procedureView, type ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';
import { ok, fail } from '../../../../../helpers/renderer/serviceResponses';
import { receipt } from '../receipt-desk/fixtures';
import { connectResponse, context } from './fixtures';
vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const service = vi.mocked(ballotDeskService);
const { downloadFile } = vi.hoisted(() => ({ downloadFile: vi.fn() }));
vi.mock('@/renderer/presentation/features/shared/common/downloadFile', () => ({ downloadFile }));
const connected = connectResponse();
if (!connected.success) throw new Error(connected.error.message);
const session = connected.data;
beforeEach(() => {
  vi.resetAllMocks();
});

it('lists each assigned case once when the next page repeats one', async () => {
  const first = crypto.randomUUID(),
    second = crypto.randomUUID(),
    third = crypto.randomUUID(),
    cursor = crypto.randomUUID();
  service.cases
    .mockResolvedValueOnce(ok({ items: [first, second], next: cursor }))
    .mockResolvedValueOnce(ok({ items: [second, third], next: null }));
  render(<CaseProcedures session={session} />);
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  fireEvent.click(await screen.findByRole('button', { name: 'More cases' }));
  await screen.findByRole('button', { name: third });
  expect(service.cases).toHaveBeenLastCalledWith({ context, after: cursor });
  expect(screen.getAllByRole('button', { name: /^[0-9a-f-]{36}$/ }).map((button) => button.textContent)).toEqual([
    first,
    second,
    third,
  ]);
  expect(screen.queryByRole('button', { name: 'More cases' })).toBeNull();
});

const id = () => crypto.randomUUID();
const digest = (hex: string) => 'sha256:' + hex.repeat(64);
const policyPin = { manifestDigest: digest('1'), policyRevision: '3' };
function procedure(
  deskActions: Partial<ProcedureView['deskActions']> = {},
  extra: Partial<ProcedureView> = {},
): ProcedureView {
  return procedureView.parse({
    ...receipt(),
    caseId: id(),
    receiptNumber: id(),
    caseKind: 'GENERAL_PROTEST',
    lifecycle: 'OPEN',
    caseRevision: '2',
    decisionHeadId: null,
    facts: 'A filing',
    scope: { meetId: context.meetId, coverage: 'MEET', eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
    deskActions: {
      routePolicyIds: [],
      canLink: false,
      referralAuthorities: [],
      canCloseHandover: false,
      noticeIds: [],
      applicationBarrierId: null,
      ...deskActions,
    },
    ...extra,
  } satisfies ProcedureView);
}
async function openCase(record: ReturnType<typeof procedure>) {
  service.cases.mockResolvedValueOnce(ok({ items: [record.caseId], next: null }));
  service.procedure.mockResolvedValueOnce(ok(record));
  render(<CaseProcedures session={session} />);
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  fireEvent.click(await screen.findByRole('button', { name: record.caseId }));
  await screen.findByText('Case revision ' + record.caseRevision);
}
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const readBlob = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });

it('records an external referral with its evidence and reloads the case', async () => {
  const record = procedure({ referralAuthorities: ['Panel B', 'Panel C'] });
  await openCase(record);
  service.recordProcedure.mockResolvedValue(ok(record.caseId));
  service.procedure.mockResolvedValueOnce(ok({ ...record, caseRevision: '3' }));
  fireEvent.click(screen.getByRole('button', { name: 'Record external referral' }));
  enter('Receiving authority', 'Panel C');
  enter('Referral evidence (kind and digest per line)', 'DOCUMENT ' + digest('a') + '\n\n NOTICE_PROOF ' + digest('b'));
  enter('Reason', ' Outside the jury remit ');
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  expect(await screen.findByRole('heading', { name: 'Review record external referral' })).toBeVisible();
  expect(screen.getByRole('region', { name: 'Reviewed records desk' })).toHaveTextContent(record.receiptNumber);
  expect(service.recordProcedure).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
  expect(await screen.findByText('Case revision 3')).toBeVisible();
  expect(service.recordProcedure).toHaveBeenCalledWith({
    context,
    request: {
      commandId: expect.any(String),
      expiresAt: expect.any(String),
      targetId: record.caseId,
      action: {
        operation: 'ReferToExternalAuthority',
        payload: {
          caseId: record.caseId,
          expectedCaseRevision: '2',
          authorityName: 'Panel C',
          affectedScope: record.scope,
          reason: 'Outside the jury remit',
          evidenceRefs: [
            { kind: 'DOCUMENT' as const, digest: digest('a') },
            { kind: 'NOTICE_PROOF', digest: digest('b') },
          ],
        },
      },
    },
  });
  expect(service.procedure).toHaveBeenLastCalledWith({ context, caseId: record.caseId });
  expect(screen.queryByRole('button', { name: 'Confirm operation' })).toBeNull();
});

it('names the first field that fails the operation check and clears the error for another operation', async () => {
  await openCase(procedure({ referralAuthorities: ['Panel B'], canLink: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Record external referral' }));
  enter('Referral evidence (kind and digest per line)', 'DOCUMENT not-a-digest');
  enter('Reason', 'Outside the jury remit');
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Check payload.evidenceRefs.0.digest.');
  enter('Referral evidence (kind and digest per line)', 'DOCUMENT ' + digest('a') + ' extra');
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  expect(await screen.findByText('Enter one evidence kind and digest per line.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Link cases' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText('Related case IDs')).toBeVisible();
  expect(screen.queryByLabelText('Receiving authority')).toBeNull();
});

it('refuses a repeated case ID before it reads the cases to link', async () => {
  const record = procedure({ canLink: true });
  const other = id();
  await openCase(record);
  fireEvent.click(screen.getByRole('button', { name: 'Link cases' }));
  enter('Related case IDs', other + ', ' + other);
  enter('Reason', 'Same register');
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  expect(await screen.findByText('Enter each case ID only once.')).toBeVisible();
  expect(service.procedure).toHaveBeenCalledTimes(1);
});

it('routes a case for a hearing with the admissibility finding of the selected procedure', async () => {
  const policyId = id();
  const record = procedure({
    routePolicyIds: [policyId],
    hearingPolicies: [{ policyId, method: 'PANEL', authorityRoles: ['Jury'], policyPin }],
  });
  await openCase(record);
  service.recordProcedure.mockResolvedValue(ok(record.caseId));
  service.procedure.mockResolvedValueOnce(ok(record));
  fireEvent.click(screen.getByRole('button', { name: 'Route case for hearing' }));
  expect(screen.getByRole('option', { name: 'Jury · ' + policyId })).toHaveValue(policyId);
  enter('Admissibility finding', 'ADMISSIBLE');
  enter('Reason', 'Hear the protest');
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  expect(await screen.findByText('Admissibility · ADMISSIBLE')).toBeVisible();
  expect(screen.getByText('Procedure · ' + policyId)).toBeVisible();
  expect(screen.getByText('Reason · Hear the protest')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
  await waitFor(() => expect(service.recordProcedure).toHaveBeenCalled());
  expect(service.recordProcedure.mock.calls[0]![0].request.action).toEqual({
    operation: 'RouteCase',
    payload: {
      caseId: record.caseId,
      expectedCaseRevision: '2',
      policyId,
      admissibility: 'ADMISSIBLE',
      policyPin,
      bodyId: null,
      routeReason: 'Hear the protest',
    },
  });
});

it('closes a referred case with a handover to the receiving authority', async () => {
  const referral = {
    referralId: id(),
    authorityName: 'Panel B',
    reason: 'Outside the jury remit',
    referredByPersonId: id(),
    referredAt: '2026-12-01T10:00:00Z',
    caseRevision: '1',
  };
  const person = id();
  const record = procedure({ canCloseHandover: true, canCloseAfterReferral: true }, { referral });
  await openCase(record);
  service.recordProcedure.mockResolvedValue(ok(record.caseId));
  service.procedure.mockResolvedValueOnce(ok(record));
  fireEvent.click(screen.getByRole('button', { name: 'Close with handover' }));
  enter('Closure', 'REFERRED');
  enter("Receiving person's ID", person);
  enter('Next action', 'Await the ruling');
  enter('Outstanding obligations (one per line)', ' Return the target \n\nNotify the athlete');
  enter('Acceptance evidence (kind and digest per line)', 'SIGNED_MINUTES ' + digest('c'));
  enter('Notification evidence (kind and digest per line)', 'NOTICE_PROOF ' + digest('d'));
  enter('Reason', 'Handed over');
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  expect(await screen.findByText('Transfer to Panel B · Referral ' + referral.referralId)).toBeVisible();
  expect(screen.queryByText(/^Service records ·/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
  await waitFor(() => expect(service.recordProcedure).toHaveBeenCalled());
  expect(service.recordProcedure.mock.calls[0]![0].request.action).toEqual({
    operation: 'CloseProcedureCase',
    payload: {
      caseId: record.caseId,
      expectedCaseRevision: '2',
      decisionId: null,
      closure: 'REFERRED',
      reason: 'Handed over',
      noticeIds: [],
      applicationBarrierId: null,
      handover: {
        referralId: referral.referralId,
        responsiblePersonId: person,
        nextAction: 'Await the ruling',
        outstandingObligations: ['Return the target', 'Notify the athlete'],
        acceptanceEvidence: [{ kind: 'SIGNED_MINUTES', digest: digest('c') }],
        notificationEvidence: [{ kind: 'NOTICE_PROOF', digest: digest('d') }],
      },
    },
  });
});

it('saves the referral copy only while the shown referral is current', async () => {
  const referral = {
    referralId: id(),
    authorityName: 'Panel B',
    reason: 'Outside the jury remit',
    referredByPersonId: id(),
    referredAt: '2026-12-01T10:00:00Z',
    caseRevision: '1',
    evidenceRefs: [{ kind: 'DOCUMENT' as const, digest: digest('a') }],
  };
  const record = procedure({}, { referral });
  await openCase(record);
  service.procedure
    .mockResolvedValueOnce(ok(record))
    .mockResolvedValueOnce(ok({ ...record, caseRevision: '3', referral: { ...referral, referralId: id() } }));
  fireEvent.click(screen.getByRole('button', { name: 'Save referral for Panel B' }));
  await waitFor(() => expect(downloadFile).toHaveBeenCalledTimes(1));
  const [name, blob] = downloadFile.mock.calls[0] as [string, Blob];
  expect(name).toBe('referral-' + referral.referralId + '.json');
  expect(blob.type).toBe('application/json');
  expect(JSON.parse(await readBlob(blob))).toEqual({
    caseId: record.caseId,
    receiptNumber: record.receiptNumber,
    referralId: referral.referralId,
    authorityName: 'Panel B',
    reason: referral.reason,
    referredAt: referral.referredAt,
    caseRevision: '1',
    evidenceRefs: referral.evidenceRefs,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save referral for Panel B' }));
  expect(
    await screen.findByText('The referral has changed or its evidence list is unavailable. Review the case again.'),
  ).toBeVisible();
  expect(screen.getByText('Case revision 3')).toBeVisible();
  expect(downloadFile).toHaveBeenCalledTimes(1);
});

it('forgets the case when a decision notice cannot be opened', async () => {
  const noticeId = id();
  const record = procedure(
    {
      appealReview: {
        decisionId: id(),
        decisionRevision: '1',
        issuedManifestDigest: digest('f'),
        appealPolicyId: id(),
        admissibilityAuthorityPolicyId: id(),
        ordinaryAppealAllowed: true,
        finalityRuleRefs: [],
      },
      appealSource: {
        caseId: id(),
        receiptNumber: id(),
        deadlinePolicy: null,
        service: { statusRevision: '1', noticeState: 'PENDING', noticeIds: [noticeId] },
      },
    },
    { caseKind: 'APPEAL' },
  );
  await openCase(record);
  service.procedure.mockResolvedValueOnce(fail('Notice unavailable'));
  enter('Notice evidence', noticeId);
  expect(await screen.findByText('Notice unavailable')).toBeVisible();
  expect(service.procedure).toHaveBeenLastCalledWith({ context, caseId: record.caseId, noticeId });
  expect(screen.queryByText('Case revision 2')).toBeNull();
});

it('forgets the shown case when the official refreshes the assigned cases', async () => {
  const record = procedure({ canLink: true });
  await openCase(record);
  service.cases.mockResolvedValueOnce(ok({ items: [record.caseId], next: null }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh assigned cases' }));
  await waitFor(() => expect(service.cases).toHaveBeenCalledTimes(2));
  expect(service.cases).toHaveBeenLastCalledWith({ context, after: null });
  expect(screen.queryByText('Case revision 2')).toBeNull();
  expect(await screen.findByRole('button', { name: record.caseId })).toBeVisible();
});

it('discards the next cursor if reloading the first page fails', async () => {
  const first = id();
  service.cases
    .mockResolvedValueOnce(ok({ items: [first], next: id() }))
    .mockResolvedValueOnce(fail('List unavailable'))
    .mockResolvedValueOnce(ok({ items: [first], next: null }));
  render(<CaseProcedures session={session} />);
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  await screen.findByRole('button', { name: 'More cases' });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh assigned cases' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('List unavailable');
  expect(screen.queryByRole('button', { name: first })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'More cases' })).not.toBeInTheDocument();
  expect(screen.queryByText('No cases are visible for this account.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  await screen.findByRole('button', { name: first });
  expect(service.cases).toHaveBeenLastCalledWith({ context, after: null });
});
