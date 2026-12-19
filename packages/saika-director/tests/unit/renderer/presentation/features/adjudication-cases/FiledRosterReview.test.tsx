// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { FiledRosterReview } from '@/renderer/presentation/features/adjudication-cases/FiledRosterReview';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { receiptDeskService } from '@/renderer/services';

import { ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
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
  desk.connect.mockResolvedValue(ok({ context: {}, expiresAt: new Date(Date.now() + 60_000).toISOString() }) as never);
  desk.reviewRosterCase.mockResolvedValue(
    ok({
      receiptNumber: 'R-7',
      caseRevision: '2',
      lifecycle: 'OPEN',
      admissibility: 'UNDECIDED',
      documentDigest: 'digest',
      checkedAt: '2026-12-16T10:00:00.000Z',
      decisionHeadId: null,
      closureRecord: null,
    }) as never,
  );
  render(<FiledRosterReview caseId={CASE_ID} />);
  fireEvent.change(screen.getByLabelText('Eligibility case ID'), { target: { value: 'central-case' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check eligibility receipt' }));
  expect(await screen.findByText(/Receipt R-7/)).toBeInTheDocument();

  act(() => useOperatorSessionStore.getState().setStatus(status(null)));

  expect(screen.queryByText(/Receipt R-7/)).not.toBeInTheDocument();
});

it('ignores an eligibility receipt that arrives after the operator changed', async () => {
  desk.connect.mockResolvedValue(ok({ context: {}, expiresAt: new Date(Date.now() + 60_000).toISOString() }) as never);
  let answer!: (value: unknown) => void;
  desk.reviewRosterCase.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }) as never,
  );
  render(<FiledRosterReview caseId={CASE_ID} />);
  fireEvent.change(screen.getByLabelText('Eligibility case ID'), { target: { value: 'central-case' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check eligibility receipt' }));
  await waitFor(() => expect(desk.reviewRosterCase).toHaveBeenCalledTimes(1));

  act(() => useOperatorSessionStore.getState().setStatus(status(null)));
  await act(async () =>
    answer(
      ok({
        receiptNumber: 'R-8',
        caseRevision: '2',
        lifecycle: 'OPEN',
        admissibility: 'UNDECIDED',
        documentDigest: 'digest',
        checkedAt: '2026-12-16T10:00:00.000Z',
        decisionHeadId: null,
        closureRecord: null,
      }),
    ),
  );

  expect(screen.queryByText(/Receipt R-8/)).not.toBeInTheDocument();
});

it('reports a rejected eligibility check and drops the error when its input changes', async () => {
  desk.connect.mockRejectedValueOnce('offline');
  render(<FiledRosterReview caseId={CASE_ID} />);
  const input = screen.getByLabelText('Eligibility case ID');
  fireEvent.change(input, { target: { value: '22222222-2222-4222-8222-222222222222' } });
  const submit = screen.getByRole('button', { name: 'Check eligibility receipt' });
  fireEvent.click(submit);
  expect(submit).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify the eligibility receipt');
  expect(submit).toBeEnabled();
  fireEvent.change(input, { target: { value: '' } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
