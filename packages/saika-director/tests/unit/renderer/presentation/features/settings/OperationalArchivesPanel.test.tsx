import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OperationalArchivesPanel } from '@/renderer/presentation/features/settings/OperationalArchivesPanel';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { operationalArchivesService } from '@/renderer/services';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const inspection = {
  path: '/backups/director.sqlite',
  fileName: 'director.sqlite',
  sizeBytes: 4096,
  sha256: 'a'.repeat(64),
  schemaVersion: 42,
  championshipCount: 1,
  integrityOk: true,
  inspectedAt: '2026-11-16T09:00:00.000Z',
};
const pending = {
  sourceFileName: 'director.sqlite',
  stagedSha256: 'b'.repeat(64),
  schemaVersion: 42,
  stagedAt: '2026-11-16T09:00:00.000Z',
  recoveryCopyWillBeCreated: true as const,
};

function notifications() {
  return useNotificationStore.getState().notifications.map(({ type, message }) => ({ type, message }));
}

describe('OperationalArchivesPanel', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useNotificationStore.setState({ notifications: [] });
  });

  it('holds inspection until a pending restore check succeeds and lets the operator retry a failed check', async () => {
    vi.mocked(operationalArchivesService.getPendingRestore)
      .mockResolvedValueOnce(fail('Archive store is unavailable'))
      .mockResolvedValue(ok(pending));
    render(<OperationalArchivesPanel />);
    expect(screen.getByRole('status')).toHaveTextContent('Checking for a pending restore');
    expect(screen.queryByRole('button', { name: 'Inspect restore candidate' })).not.toBeInTheDocument();
    await waitFor(() => expect(notifications()).toEqual([{ type: 'error', message: 'Archive store is unavailable' }]));
    expect(screen.queryByRole('button', { name: 'Inspect restore candidate' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry pending restore check' }));
    expect(await screen.findByRole('button', { name: 'Cancel pending restore' })).toBeEnabled();
    expect(operationalArchivesService.inspectRestoreCandidate).not.toHaveBeenCalled();
  });

  it('notifies failed backup, inspection, staging and cancellation commands with their messages', async () => {
    vi.mocked(operationalArchivesService.getPendingRestore).mockResolvedValue(ok(null));
    vi.mocked(operationalArchivesService.createDatabaseBackup).mockResolvedValue(fail('Disk is full'));
    vi.mocked(operationalArchivesService.inspectRestoreCandidate)
      .mockResolvedValueOnce(fail('Backup file is not a Director database'))
      .mockResolvedValueOnce(
        ok({
          status: 'READY' as const,
          candidateToken: '00000000-0000-4000-8000-000000000001',
          inspection,
          compatible: true,
          compatibilityIssues: [],
        }),
      )
      .mockResolvedValueOnce(
        ok({
          status: 'READY' as const,
          candidateToken: '00000000-0000-4000-8000-000000000002',
          inspection,
          compatible: true,
          compatibilityIssues: [],
        }),
      );
    vi.mocked(operationalArchivesService.scheduleRestore)
      .mockResolvedValueOnce(fail('Restore candidate expired', 'CONFLICT'))
      .mockResolvedValueOnce(ok(pending));
    vi.mocked(operationalArchivesService.cancelPendingRestore).mockResolvedValue(fail('Restore is already applied'));
    render(<OperationalArchivesPanel />);
    await waitFor(() => expect(operationalArchivesService.getPendingRestore).toHaveBeenCalled());

    fireEvent.click(screen.getByRole('button', { name: 'Create verified backup' }));
    await waitFor(() => expect(notifications()).toEqual([{ type: 'error', message: 'Disk is full' }]));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create verified backup' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Inspect restore candidate' }));
    await waitFor(() =>
      expect(notifications().at(-1)).toEqual({ type: 'error', message: 'Backup file is not a Director database' }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Inspect restore candidate' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Inspect restore candidate' }));
    fireEvent.click(await screen.findByLabelText(/I understand that the selected backup/));
    fireEvent.click(screen.getByRole('button', { name: 'Stage restore' }));
    await waitFor(() =>
      expect(notifications().at(-1)).toEqual({ type: 'error', message: 'Restore candidate expired' }),
    );
    expect(screen.queryByText('director.sqlite')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stage restore' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect restore candidate' }));
    const confirmation = await screen.findByLabelText(/I understand that the selected backup/);
    expect(confirmation).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Stage restore' })).toBeDisabled();
    fireEvent.click(confirmation);
    fireEvent.click(screen.getByRole('button', { name: 'Stage restore' }));
    expect(operationalArchivesService.scheduleRestore).toHaveBeenLastCalledWith({
      candidateToken: '00000000-0000-4000-8000-000000000002',
      confirmation: true,
    });
    await waitFor(() =>
      expect(notifications().at(-1)).toEqual({
        type: 'success',
        message: 'Restore staged. Restart Director to apply it.',
      }),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel pending restore' }));
    await waitFor(() =>
      expect(notifications().at(-1)).toEqual({ type: 'error', message: 'Restore is already applied' }),
    );
    expect(await screen.findByRole('button', { name: 'Inspect restore candidate' })).toBeEnabled();
    expect(screen.queryByText('Restore pending for the next Director restart')).not.toBeInTheDocument();
  });

  it('checks whether the restore is already pending after a lost staging response', async () => {
    vi.mocked(operationalArchivesService.getPendingRestore)
      .mockResolvedValueOnce(ok(null))
      .mockResolvedValue(ok(pending));
    vi.mocked(operationalArchivesService.inspectRestoreCandidate).mockResolvedValue(
      ok({
        status: 'READY' as const,
        candidateToken: '00000000-0000-4000-8000-000000000001',
        inspection,
        compatible: true,
        compatibilityIssues: [],
      }),
    );
    vi.mocked(operationalArchivesService.scheduleRestore).mockRejectedValueOnce(new Error('Response lost'));
    render(<OperationalArchivesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Inspect restore candidate' }));
    fireEvent.click(await screen.findByLabelText(/I understand that the selected backup/));
    fireEvent.click(screen.getByRole('button', { name: 'Stage restore' }));

    await waitFor(() => expect(notifications().at(-1)).toEqual({ type: 'error', message: 'Response lost' }));
    expect(operationalArchivesService.getPendingRestore).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('button', { name: 'Cancel pending restore' })).toBeEnabled();
    expect(operationalArchivesService.scheduleRestore).toHaveBeenCalledOnce();
  });

  it('requires a fresh check if both cancelling and reading the pending restore fail', async () => {
    vi.mocked(operationalArchivesService.getPendingRestore)
      .mockResolvedValueOnce(ok(pending))
      .mockResolvedValueOnce(fail('Archive unavailable'))
      .mockResolvedValue(ok(pending));
    vi.mocked(operationalArchivesService.cancelPendingRestore).mockRejectedValueOnce(
      new Error('Cancellation interrupted'),
    );
    render(<OperationalArchivesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel pending restore' }));
    const retry = await screen.findByRole('button', { name: 'Retry pending restore check' });
    expect(notifications().map(({ message }) => message)).toEqual(['Cancellation interrupted', 'Archive unavailable']);
    expect(screen.queryByRole('button', { name: 'Cancel pending restore' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Inspect restore candidate' })).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: 'Cancel pending restore' })).toBeEnabled();
    expect(operationalArchivesService.cancelPendingRestore).toHaveBeenCalledOnce();
    expect(operationalArchivesService.getPendingRestore).toHaveBeenCalledTimes(3);
  });

  it('notifies the completed backup and the cancellation outcome', async () => {
    vi.mocked(operationalArchivesService.getPendingRestore).mockResolvedValue(ok(pending));
    vi.mocked(operationalArchivesService.createDatabaseBackup).mockResolvedValue(
      ok({ status: 'COMPLETED' as const, inspection }),
    );
    vi.mocked(operationalArchivesService.cancelPendingRestore).mockResolvedValue(ok({ cancelled: false }));
    render(<OperationalArchivesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel pending restore' }));
    await waitFor(() => expect(notifications()).toEqual([{ type: 'success', message: 'No restore was pending' }]));

    fireEvent.click(screen.getByRole('button', { name: 'Create verified backup' }));
    await waitFor(() =>
      expect(notifications().at(-1)).toEqual({
        type: 'success',
        message: 'Verified database backup created: director.sqlite',
      }),
    );
  });
});
