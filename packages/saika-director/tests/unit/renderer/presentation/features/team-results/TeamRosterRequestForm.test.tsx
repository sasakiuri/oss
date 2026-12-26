// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TeamRosterRequestForm } from '@/renderer/presentation/features/team-results/TeamRosterRequestForm';
import { adjudicationCasesService } from '@/renderer/services';
import type { FiledRosterRequest, TeamRosterBasis } from '@/shared/ipc/contracts/teamRosterRequest.schema';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const eventId = '11111111-1111-4111-8111-111111111111';
const member: TeamRosterBasis['filed'][number] = {
  participantId: 'athlete-1',
  playerName: 'Alex Archer',
  familyName: 'Archer',
  teamName: 'Team A',
  nationCode: 'JPN',
  gender: 'M',
  entryStatus: 'COMPETING',
};
const basis: TeamRosterBasis = {
  eventId,
  teamId: 'team-a',
  revision: 3,
  source: 'FIRST_TEAM_RESULT',
  sourceResultId: null,
  filed: [member],
  proposed: [],
  resultSources: [],
};
const preview = { basis, digest: 'e'.repeat(64) };

function filed(id: string): FiledRosterRequest {
  return {
    request: {
      id,
      eventId,
      teamId: 'team-a',
      expectedDigest: preview.digest,
      applicant: 'Team leader',
      receivedBy: 'Clerk',
      receivedAt: '2026-05-01T10:00:00.000Z',
      reason: 'Replace athlete',
      deadlineAt: null,
      ruleReference: null,
      authorityReference: null,
    },
    basis,
    recordedAt: '2026-05-01T10:01:00.000Z',
  };
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function fillRequired() {
  change('Applicant', ' Team leader ');
  change('Received by', 'Clerk');
  change('Received at (local time)', '2026-05-01T10:00');
  change('Requested change and reason', 'Replace athlete');
}

describe('TeamRosterRequestForm', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('reviews the roster, files the request with the entered values and starts a new request afterwards', async () => {
    vi.mocked(adjudicationCasesService.previewRosterRequest).mockResolvedValue(ok(preview));
    vi.mocked(adjudicationCasesService.fileRosterRequest).mockImplementation(async (input) => ok(filed(input.id)));
    render(<TeamRosterRequestForm eventId={eventId} teamId="team-a" />);
    expect(adjudicationCasesService.previewRosterRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review roster change' }));
    expect(screen.getByRole('button', { name: 'Review roster change' })).toBeDisabled();
    expect(await screen.findByText('Filed roster · revision 3')).toBeVisible();
    expect(adjudicationCasesService.previewRosterRequest).toHaveBeenCalledWith({ eventId, teamId: 'team-a' });
    expect(screen.queryByRole('button', { name: 'Review roster change' })).not.toBeInTheDocument();

    fillRequired();
    change('Applicable deadline (local time)', '2026-05-01T12:00');
    change('Adopted rule reference', ' 6.4 ');
    fireEvent.click(screen.getByRole('button', { name: 'File request for review' }));
    expect(screen.getByRole('button', { name: 'File request for review' })).toBeDisabled();
    expect(await screen.findByRole('status')).toHaveTextContent(/^Filed in Adjudication Cases · /);
    expect(adjudicationCasesService.fileRosterRequest).toHaveBeenCalledWith({
      id: expect.any(String),
      eventId,
      teamId: 'team-a',
      expectedDigest: preview.digest,
      applicant: 'Team leader',
      receivedBy: 'Clerk',
      receivedAt: new Date('2026-05-01T10:00').toISOString(),
      reason: 'Replace athlete',
      deadlineAt: new Date('2026-05-01T12:00').toISOString(),
      ruleReference: '6.4',
      authorityReference: null,
    });
    const firstId = vi.mocked(adjudicationCasesService.fileRosterRequest).mock.calls[0]![0].id;
    expect(screen.getByRole('status')).toHaveTextContent(firstId);
    expect(screen.queryByRole('form', { name: 'Team roster change request' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review roster change' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await screen.findByRole('form', { name: 'Team roster change request' });
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: 'File request for review' }));
    await waitFor(() => expect(adjudicationCasesService.fileRosterRequest).toHaveBeenCalledTimes(2));
    expect(vi.mocked(adjudicationCasesService.fileRosterRequest).mock.calls[1]![0].id).not.toBe(firstId);
  });

  it('shows a failed review as its message or the fallback text, and Cancel discards the review and the error', async () => {
    vi.mocked(adjudicationCasesService.previewRosterRequest)
      .mockResolvedValueOnce(fail('Roster locked'))
      .mockRejectedValueOnce('offline')
      .mockResolvedValueOnce(ok(preview))
      .mockResolvedValueOnce(fail('Roster changed'));
    render(<TeamRosterRequestForm eventId={eventId} teamId="team-a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review roster change' }));
    expect(await screen.findByText('Roster locked')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Review roster change' }));
    expect(await screen.findByText('Could not review the team roster')).toBeVisible();
    expect(screen.queryByText('Roster locked')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review roster change' }));
    await screen.findByRole('form', { name: 'Team roster change request' });
    expect(screen.queryByText('Could not review the team roster')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh roster' }));
    expect(await screen.findByText('Roster changed')).toBeVisible();
    expect(screen.getByRole('form', { name: 'Team roster change request' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Roster changed')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Team roster change request' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review roster change' })).toBeEnabled();
  });

  it('keeps the request after a failed filing and shows its message or the fallback text', async () => {
    vi.mocked(adjudicationCasesService.previewRosterRequest).mockResolvedValue(ok(preview));
    let rejectFiling: ((reason: unknown) => void) | undefined;
    vi.mocked(adjudicationCasesService.fileRosterRequest)
      .mockResolvedValueOnce(fail('Digest changed'))
      .mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectFiling = reject;
        }) as ReturnType<typeof adjudicationCasesService.fileRosterRequest>,
      );
    render(<TeamRosterRequestForm eventId={eventId} teamId="team-a" />);
    fireEvent.click(screen.getByRole('button', { name: 'Review roster change' }));
    await screen.findByRole('form', { name: 'Team roster change request' });
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: 'File request for review' }));
    expect(await screen.findByText('Digest changed')).toBeVisible();
    expect(screen.getByLabelText('Applicant')).toHaveValue(' Team leader ');

    fireEvent.click(screen.getByRole('button', { name: 'File request for review' }));
    expect(screen.queryByText('Digest changed')).not.toBeInTheDocument();
    for (const name of ['File request for review', 'Refresh roster', 'Cancel'])
      expect(screen.getByRole('button', { name })).toBeDisabled();
    await act(async () => rejectFiling!('offline'));
    expect(screen.getByText('Could not file the team roster request')).toBeVisible();
    const calls = vi.mocked(adjudicationCasesService.fileRosterRequest).mock.calls;
    expect(calls[1]![0].id).toBe(calls[0]![0].id);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
