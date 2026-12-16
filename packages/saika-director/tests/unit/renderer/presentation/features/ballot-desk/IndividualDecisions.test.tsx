// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { IndividualDecisions } from '@/renderer/presentation/features/ballot-desk/IndividualDecisions';
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';

const service = vi.hoisted(() => ({
  individualProposals: vi.fn(),
  individualReview: vi.fn(),
  issueIndividual: vi.fn(),
}));
vi.mock('@/renderer/services', () => ({ ballotDeskService: service }));
const context = {
  origin: 'https://desk.test',
  profileId: 'office-profile',
  principalId: 'account',
  personId: 'official',
  meetId: 'meet',
  workspaceId: 'workspace',
};
const session = {
  context,
  mode: 'ACTIVE',
  expiresAt: new Date(Date.now() + 90000).toISOString(),
} as BallotSession;
const wrap = <T,>(data: T) => ({ success: true, data });
beforeEach(() => {
  vi.resetAllMocks();
});

it('lists each individual proposal once when the next page repeats one', async () => {
  service.individualProposals
    .mockResolvedValueOnce(wrap({ items: ['first', 'second'], next: 'cursor' }))
    .mockResolvedValueOnce(wrap({ items: ['second', 'third'], next: null }));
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
