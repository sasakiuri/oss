// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { FiledRosterReview } from '@/renderer/presentation/features/adjudication-cases/FiledRosterReview';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { receiptDeskService } from '@/renderer/services';

import { deskSession, eligibilityCaseId, rosterReview } from '../receipt-desk/fixtures';
import { ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const receiptNumber = '77777777-7777-4777-8777-777777777777';
const desk = vi.mocked(receiptDeskService);
const CASE_ID = '11111111-1111-4111-8111-111111111111';
const status = (actorId: string | null) => ({
  enabled: true,
  setupRequired: false,
  actor: actorId
    ? { id: actorId, name: 'Jury member', permissions: ['OFFICIATE' as const], officialRoles: [], disabled: false }
    : null,
  expiresAt: actorId ? new Date(Date.now() + 60_000).toISOString() : null,
});

beforeEach(() => {
  vi.resetAllMocks();
  useOperatorSessionStore.setState({ status: status(CASE_ID), actorGeneration: 0 });
});

it("forgets an eligibility receipt read with the previous operator's desk connection", async () => {
  desk.connect.mockResolvedValue(ok(deskSession('ACTIVE', { expiresAt: new Date(Date.now() + 60_000).toISOString() })));
  desk.reviewRosterCase.mockResolvedValue(ok(rosterReview(receiptNumber)));
  render(<FiledRosterReview caseId={CASE_ID} />);
  fireEvent.change(screen.getByLabelText('Eligibility case ID'), { target: { value: eligibilityCaseId } });
  fireEvent.click(screen.getByRole('button', { name: 'Check eligibility receipt' }));
  expect(await screen.findByText(new RegExp('Receipt ' + receiptNumber))).toBeInTheDocument();

  act(() => useOperatorSessionStore.getState().setStatus(status(null)));

  expect(screen.queryByText(new RegExp('Receipt ' + receiptNumber))).not.toBeInTheDocument();
});

it('ignores an eligibility receipt that arrives after the operator changed', async () => {
  desk.connect.mockResolvedValue(ok(deskSession('ACTIVE', { expiresAt: new Date(Date.now() + 60_000).toISOString() })));
  const laterReceipt = '88888888-8888-4888-8888-888888888888';
  let answer!: (value: Awaited<ReturnType<typeof desk.reviewRosterCase>>) => void;
  desk.reviewRosterCase.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  render(<FiledRosterReview caseId={CASE_ID} />);
  fireEvent.change(screen.getByLabelText('Eligibility case ID'), { target: { value: eligibilityCaseId } });
  fireEvent.click(screen.getByRole('button', { name: 'Check eligibility receipt' }));
  await waitFor(() => expect(desk.reviewRosterCase).toHaveBeenCalledTimes(1));

  act(() => useOperatorSessionStore.getState().setStatus(status(null)));
  await act(async () => answer(ok(rosterReview(laterReceipt))));

  expect(screen.queryByText(new RegExp('Receipt ' + laterReceipt))).not.toBeInTheDocument();
});

it('reports a rejected eligibility check and drops the error when its input changes', async () => {
  desk.connect.mockRejectedValueOnce('offline');
  render(<FiledRosterReview caseId={CASE_ID} />);
  const input = screen.getByLabelText('Eligibility case ID');
  fireEvent.change(input, { target: { value: eligibilityCaseId } });
  const submit = screen.getByRole('button', { name: 'Check eligibility receipt' });
  fireEvent.click(submit);
  expect(submit).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify the eligibility receipt');
  expect(submit).toBeEnabled();
  fireEvent.change(input, { target: { value: '' } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
