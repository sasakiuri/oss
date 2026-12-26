// SPDX-License-Identifier: Apache-2.0
import { ballotDeskService } from '@/renderer/services';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { IndividualDecisions } from '@/renderer/presentation/features/ballot-desk/IndividualDecisions';
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const service = vi.mocked(ballotDeskService, true);

import { context } from './fixtures';
import { ok } from '../../../../../helpers/renderer/serviceResponses';
const session: BallotSession = {
  context,
  mode: 'ACTIVE',
  expiresAt: new Date(Date.now() + 90000).toISOString(),
};
beforeEach(() => {
  vi.resetAllMocks();
});

it('lists each individual proposal once when the next page repeats one', async () => {
  service.individualProposals
    .mockResolvedValueOnce(ok({ items: ['first', 'second'], next: 'cursor' }))
    .mockResolvedValueOnce(ok({ items: ['second', 'third'], next: null }));
  render(<IndividualDecisions session={session} />);
  fireEvent.click(screen.getByRole('button', { name: 'Review individual decisions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'More individual proposals' }));
  await screen.findByRole('button', { name: 'Review proposal third' });
  expect(service.individualProposals).toHaveBeenLastCalledWith({ context, after: 'cursor' });
  expect(screen.getAllByRole('button', { name: /^Review proposal / }).map((button) => button.textContent)).toEqual([
    'Review proposal first',
    'Review proposal second',
    'Review proposal third',
  ]);
  expect(screen.queryByRole('button', { name: 'More individual proposals' })).toBeNull();
});
