// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { CaseProcedures } from '@/renderer/presentation/features/ballot-desk/CaseProcedures';
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';

const service = vi.hoisted(() => ({ cases: vi.fn(), procedure: vi.fn(), recordProcedure: vi.fn() }));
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

it('lists each assigned case once when the next page repeats one', async () => {
  service.cases
    .mockResolvedValueOnce(wrap({ items: ['case-1', 'case-2'], next: 'cursor' }))
    .mockResolvedValueOnce(wrap({ items: ['case-2', 'case-3'], next: null }));
  render(<CaseProcedures session={session} />);
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  fireEvent.click(await screen.findByRole('button', { name: 'More cases' }));
  await screen.findByRole('button', { name: 'case-3' });
  expect(service.cases).toHaveBeenLastCalledWith({ context, after: 'cursor' });
  expect(screen.getAllByRole('button', { name: /^case-\d$/ }).map((button) => button.textContent)).toEqual([
    'case-1',
    'case-2',
    'case-3',
  ]);
  expect(screen.queryByRole('button', { name: 'More cases' })).toBeNull();
});
