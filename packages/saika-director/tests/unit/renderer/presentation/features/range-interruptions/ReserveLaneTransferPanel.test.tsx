// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reserveLaneTransfersService } from '@/renderer/services';
import type { ReserveLaneTransferBundle } from '@sasakiuri/saika-protocol/ReserveLaneTransfer';
import { ReserveLaneTransferPanel } from '@/renderer/presentation/features/range-interruptions/ReserveLaneTransferPanel';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { workspace, prepare, cancel, complete, resume, resumeMatch } = vi.mocked(reserveLaneTransfersService, true);

const request = {
  id: 'transfer',
  competitionId: 'competition',
  sourceLaneId: 'source',
  destinationLaneId: 'target',
  officialName: 'Jury',
  statement: 'IR 12',
};
const bundle: ReserveLaneTransferBundle = {
  version: 1,
  sourceSafetyStopId: '55555555-5555-4555-8555-555555555555',
  capturedAt: '2026-09-07T00:00:00Z',
  sessionJson: '{}',
  assignmentJson: '{}',
  competitionJson: '{}',
  request,
  digest: 'snapshot-digest',
  summary: {
    athleteId: 'athlete',
    rulePackFingerprint: 'a'.repeat(64),
    athleteName: 'Alex',
    matchShots: 14,
    totalScoreX10: 1437,
    remainingSeconds: 240,
  },
};
const grant = {
  id: 'grant',
  transferId: 'transfer',
  remainingSeconds: 540,
  unlimitedSightingShots: true,
  officialName: 'Jury',
  statement: 'IR 12',
};
const lanes = [
  { laneId: 'source', label: 'Firing point 1' },
  { laneId: 'target', label: 'Firing point 2' },
];

function renderOpen() {
  const view = render(<ReserveLaneTransferPanel competitionId="competition" lanes={lanes} />);
  fireEvent.click(screen.getByText('Reserve Lane transfer'));
  return view;
}

function identifyOfficial() {
  fireEvent.change(screen.getByLabelText('Transfer / resume official'), { target: { value: 'Jury B' } });
  fireEvent.change(screen.getByLabelText('Decision / IR reference'), { target: { value: 'IR 13' } });
}

describe('ReserveLaneTransferPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the frozen evidence and requires confirmation before completing a prepared transfer', async () => {
    workspace.mockResolvedValue(ok([{ request, operations: ['SOURCE_PREPARED'], recordedGrant: undefined, bundle }]));
    complete.mockResolvedValue(ok(bundle));
    renderOpen();
    const apply = await screen.findByRole('button', { name: 'Complete or retry transfer' });
    expect(apply).toBeDisabled();
    expect(screen.getByText(/Alex · 14 MATCH shots · 143.7 points · 240s remaining/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /confirm the athlete/ }));
    fireEvent.click(apply);
    await waitFor(() =>
      expect(complete).toHaveBeenCalledWith({ id: 'transfer', expectedDigest: 'snapshot-digest', confirmed: true }),
    );
    expect(screen.queryByRole('button', { name: 'Apply or retry recorded resume grant' })).not.toBeInTheDocument();
  });

  it('shows a failed load as the response message and a rejected load as the load fallback', async () => {
    workspace.mockResolvedValue(fail('Transfer ledger unavailable'));
    const { unmount } = renderOpen();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Transfer ledger unavailable$/);
    unmount();

    // @ts-expect-error Exercise the fallback for a malformed failure with no error.
    workspace.mockResolvedValue({ success: false });
    const second = renderOpen();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Reserve transfer failed$/);
    second.unmount();

    workspace.mockRejectedValue('offline');
    renderOpen();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Unable to load transfers$/);
  });

  it.each(['retry', 'cancel'])(
    'renews a draft after a saved preparation fails and the operator chooses %s',
    async (action) => {
      workspace.mockResolvedValue(ok([]));
      prepare
        .mockImplementationOnce(async (saved: typeof request) => {
          workspace.mockResolvedValue(
            ok([{ request: saved, operations: ['FAILED'], recordedGrant: undefined, bundle: null }]),
          );
          return fail('Source unavailable');
        })
        .mockResolvedValue(ok(bundle));
      cancel.mockResolvedValue({ success: true });
      renderOpen();
      fireEvent.change(await screen.findByLabelText(/^Source Lane/), { target: { value: 'source' } });
      fireEvent.change(screen.getByLabelText(/^Reserve Lane/), { target: { value: 'target' } });
      identifyOfficial();
      const prepareButton = screen.getByRole('button', { name: 'Prepare source snapshot' });
      fireEvent.click(prepareButton);
      expect(await screen.findByRole('alert')).toHaveTextContent('Source unavailable');
      const saved = prepare.mock.calls[0]![0];
      const recover = screen.getByRole('button', {
        name: action === 'retry' ? 'Retry source snapshot' : /Cancel preparation/,
      });
      await waitFor(() => expect(recover).toBeEnabled());
      fireEvent.click(recover);
      const command = action === 'retry' ? prepare : cancel;
      const cancelled = expect.objectContaining({ id: saved.id });
      await waitFor(() =>
        expect(command).toHaveBeenNthCalledWith(action === 'retry' ? 2 : 1, action === 'retry' ? saved : cancelled),
      );
      await waitFor(() => expect(prepareButton).toBeEnabled());
      fireEvent.change(screen.getByLabelText('Decision / IR reference'), { target: { value: 'IR 14' } });
      fireEvent.click(prepareButton);
      await waitFor(() => expect(prepare).toHaveBeenLastCalledWith(expect.objectContaining({ statement: 'IR 14' })));
      expect(prepare.mock.calls.at(-1)![0].id).not.toBe(saved.id);
      await waitFor(() => expect(prepareButton).toBeEnabled());
    },
  );

  it('shows a failed preparation, retry and cancellation as the response message', async () => {
    workspace.mockResolvedValue(ok([{ request, operations: ['FAILED'], recordedGrant: undefined, bundle: null }]));
    prepare.mockResolvedValue(fail('The source Lane is not under safety STOP'));
    cancel.mockResolvedValue(fail('The transfer is already retired'));
    renderOpen();

    fireEvent.click(await screen.findByRole('button', { name: 'Retry source snapshot' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The source Lane is not under safety STOP$/);
    expect(prepare).toHaveBeenCalledWith(request);

    prepare.mockResolvedValue(fail('The reserve Lane has shots'));
    fireEvent.change(screen.getByLabelText(/^Source Lane/), { target: { value: 'source' } });
    fireEvent.change(screen.getByLabelText(/^Reserve Lane/), { target: { value: 'target' } });
    identifyOfficial();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Prepare source snapshot' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Prepare source snapshot' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The reserve Lane has shots$/));

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Cancel preparation using the official and reason above' }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel preparation using the official and reason above' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The transfer is already retired$/));
  });

  it('allows cancellation to finish but never offers completion after source cancellation', async () => {
    workspace.mockResolvedValue(
      ok([
        {
          request,
          bundle,
          operations: ['SOURCE_PREPARED', 'SOURCE_CANCELLED', 'FAILED'],
          recordedGrant: undefined,
        },
      ]),
    );
    renderOpen();
    const retry = await screen.findByRole('button', { name: /Cancel preparation/ });
    identifyOfficial();
    expect(retry).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Complete or retry transfer' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /confirm the athlete/ })).not.toBeInTheDocument();
  });

  it('shows a failed completion as the response message, the response fallback or the command fallback', async () => {
    workspace.mockResolvedValue(ok([{ request, operations: ['SOURCE_PREPARED'], recordedGrant: undefined, bundle }]));
    complete.mockResolvedValue(fail('The snapshot digest changed'));
    renderOpen();
    const apply = await screen.findByRole('button', { name: 'Complete or retry transfer' });
    fireEvent.click(screen.getByRole('checkbox', { name: /confirm the athlete/ }));
    fireEvent.click(apply);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The snapshot digest changed$/);

    // @ts-expect-error Exercise the fallback for a malformed failure with no error.
    complete.mockResolvedValue({ success: false });
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^Reserve transfer failed$/));

    complete.mockRejectedValue('socket closed');
    await waitFor(() => expect(apply).toBeEnabled());
    fireEvent.click(apply);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^Transfer failed$/));
  });

  it('blocks a damaged grant only on its own transfer', async () => {
    const operations = ['TARGET_ACTIVE', 'RESUME_AUTHORIZED'];
    workspace.mockResolvedValue(
      ok([
        { request: { ...request, id: 'damaged' }, operations, recordedGrant: null, bundle },
        { request, operations, recordedGrant: grant, bundle },
      ]),
    );
    resume.mockResolvedValue({ success: true });
    renderOpen();
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid recorded resume grant/i);
    identifyOfficial();
    fireEvent.click(screen.getByRole('button', { name: 'Apply or retry recorded resume grant' }));
    await waitFor(() => expect(resume).toHaveBeenCalledExactlyOnceWith(grant));
  });

  it('shows a failed resume as the response message', async () => {
    workspace.mockResolvedValue(
      ok([
        {
          request,
          operations: ['TARGET_ACTIVE', 'RESUME_AUTHORIZED'],
          recordedGrant: grant,
          bundle,
        },
      ]),
    );
    resume.mockResolvedValue(fail('The reserve Lane is not ready'));
    renderOpen();
    const apply = await screen.findByRole('button', { name: 'Apply or retry recorded resume grant' });
    identifyOfficial();
    fireEvent.click(apply);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The reserve Lane is not ready$/);
    expect(resume).toHaveBeenCalledWith(grant);
  });

  it('shows a failed MATCH resume as the response message', async () => {
    workspace.mockResolvedValue(
      ok([
        {
          request,
          operations: ['TARGET_ACTIVE', 'RESUME_AUTHORIZED', 'RESUMED'],
          recordedGrant: grant,
          bundle,
        },
      ]),
    );
    resumeMatch.mockResolvedValue(fail('The sighting period is still running'));
    renderOpen();
    fireEvent.click(await screen.findByRole('button', { name: 'End extra sighting and resume MATCH' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The sighting period is still running$/);
    expect(resumeMatch).toHaveBeenCalledWith({ id: 'transfer' });
  });
});
