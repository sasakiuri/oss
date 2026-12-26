// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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
  desk.reviewRosterCase.mockResolvedValue(ok(rosterReview(receiptNumber)));
});
afterEach(() => {
  vi.useRealTimers();
});

function check() {
  render(<FiledRosterReview caseId={CASE_ID} />);
  fireEvent.change(screen.getByLabelText('Eligibility case ID'), { target: { value: eligibilityCaseId } });
  fireEvent.click(screen.getByRole('button', { name: 'Check eligibility receipt' }));
}

it('forgets an eligibility receipt when the desk connection that read it expires', async () => {
  desk.connect.mockResolvedValue(ok(deskSession('ACTIVE', { expiresAt: new Date(Date.now() + 100).toISOString() })));
  check();
  expect(await screen.findByText(new RegExp('Receipt ' + receiptNumber))).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText(new RegExp('Receipt ' + receiptNumber))).not.toBeInTheDocument());
  expect(screen.queryByRole('alert')).toBeNull();
});

it('does not show an eligibility receipt read with a desk connection that already expired', async () => {
  desk.connect.mockResolvedValue(ok(deskSession('ACTIVE', { expiresAt: new Date(Date.now()).toISOString() })));
  check();
  await waitFor(() => expect(desk.reviewRosterCase).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check eligibility receipt' })).toBeEnabled());
  expect(screen.queryByText(new RegExp('Receipt ' + receiptNumber))).toBeNull();
});
