// SPDX-License-Identifier: MIT
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { FiledRosterReview } from '@/renderer/presentation/features/adjudication-cases/FiledRosterReview';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { receiptDeskService } from '@/renderer/services';

import { ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const desk = vi.mocked(receiptDeskService);
const CASE_ID = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  useOperatorSessionStore.setState({
    status: {
      enabled: true,
      setupRequired: false,
      actor: { id: CASE_ID, name: 'Jury member', permissions: ['OFFICIATE'], officialRoles: [], disabled: false },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    actorGeneration: 0,
  });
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
});
afterEach(() => {
  vi.useRealTimers();
});

function check() {
  render(<FiledRosterReview caseId={CASE_ID} />);
  fireEvent.change(screen.getByLabelText('Eligibility case ID'), { target: { value: 'central-case' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check eligibility receipt' }));
}

it('forgets an eligibility receipt when the desk connection that read it expires', async () => {
  desk.connect.mockResolvedValue(ok({ context: {}, expiresAt: new Date(Date.now() + 100).toISOString() }) as never);
  check();
  expect(await screen.findByText(/Receipt R-7/)).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(/Receipt R-7/)).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not show an eligibility receipt read with a desk connection that already expired', async () => {
  desk.connect.mockResolvedValue(ok({ context: {}, expiresAt: new Date(Date.now()).toISOString() }) as never);
  check();
  await waitFor(() => expect(desk.reviewRosterCase).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check eligibility receipt' })).toBeEnabled());
  expect(screen.queryByText(/Receipt R-7/)).toBeNull();
});
