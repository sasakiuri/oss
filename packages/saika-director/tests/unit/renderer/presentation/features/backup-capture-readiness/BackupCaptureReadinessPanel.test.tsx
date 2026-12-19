import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BackupCaptureReadinessPanel } from '@/renderer/presentation/features/backup-capture-readiness/BackupCaptureReadinessPanel';
import { backupCaptureReadinessService } from '@/renderer/services';
import type { BackupCaptureReadinessDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', () => ({
  backupCaptureReadinessService: { get: vi.fn(), save: vi.fn(), sources: vi.fn() },
}));
let data: BackupCaptureReadinessDto;
beforeEach(() => {
  vi.clearAllMocks();
  data = {
    settings: { competitionId: 'competition', eventId: null, mode: 'DISABLED', maximumAgeMilliseconds: 15_000 },
    revision: 'first',
    health: { state: 'DISABLED', issues: [] },
  };
  vi.mocked(backupCaptureReadinessService.get).mockImplementation(async () => ({ success: true, data }));
  vi.mocked(backupCaptureReadinessService.sources).mockResolvedValue(
    ok([{ eventId: 'event', label: 'Air Rifle · backup.csv' }]),
  );
});
describe('backup capture readiness controls', () => {
  it('saves the selected event, independent enforcement mode and freshness interval', async () => {
    vi.mocked(backupCaptureReadinessService.save).mockImplementation(async (input) => {
      data = { settings: input, revision: 'second', health: { state: 'STOPPED', issues: ['Start backup capture'] } };
      return { success: true, data };
    });
    render(<BackupCaptureReadinessPanel competitionId="competition" />);
    expect(
      within(await screen.findByLabelText('Backup check mode'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Disabled', 'Advisory', 'Required']);
    fireEvent.change(await screen.findByLabelText('Backup check mode'), { target: { value: 'REQUIRED' } });
    fireEvent.change(screen.getByLabelText('Independent backup source'), { target: { value: 'event' } });
    fireEvent.change(screen.getByLabelText('Maximum backup check age (seconds)'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save backup checks' }));
    await waitFor(() =>
      expect(backupCaptureReadinessService.save).toHaveBeenCalledWith({
        competitionId: 'competition',
        eventId: 'event',
        mode: 'REQUIRED',
        maximumAgeMilliseconds: 30_000,
        expectedRevision: 'first',
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Start backup capture');
  });
  it('shows stale-source warnings and allows reloading settings after a rejected edit', async () => {
    data = {
      ...data,
      settings: { ...data.settings, mode: 'ADVISORY', eventId: 'event' },
      health: { state: 'STALE', issues: ['Snapshot is too old'] },
    };
    vi.mocked(backupCaptureReadinessService.save).mockRejectedValue(new Error('Settings changed'));
    render(<BackupCaptureReadinessPanel competitionId="competition" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Snapshot is too old');
    fireEvent.change(screen.getByLabelText('Backup check mode'), { target: { value: 'REQUIRED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save backup checks' }));
    await screen.findByText('Settings changed');
    fireEvent.click(screen.getByRole('button', { name: 'Reload saved settings' }));
    expect(screen.getByLabelText('Backup check mode')).toHaveValue('ADVISORY');
  });
  it('shows failed readiness and source loads and a failed save as their messages', async () => {
    vi.mocked(backupCaptureReadinessService.get).mockResolvedValueOnce(fail('Readiness is unavailable'));
    const { unmount: unmountReadiness } = render(<BackupCaptureReadinessPanel competitionId="competition" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Readiness is unavailable$/);
    unmountReadiness();

    vi.mocked(backupCaptureReadinessService.sources).mockResolvedValueOnce(fail('Backup sources are unavailable'));
    const { unmount: unmountSources } = render(<BackupCaptureReadinessPanel competitionId="competition" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Backup sources are unavailable$/);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    unmountSources();

    vi.mocked(backupCaptureReadinessService.save).mockResolvedValue(fail('Settings changed', 'CONFLICT'));
    render(<BackupCaptureReadinessPanel competitionId="competition" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save backup checks' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Settings changed$/);
    expect(screen.queryByText('Backup capture settings saved.')).not.toBeInTheDocument();
  });
  it('polls at once on a refresh signal and keeps the unsaved draft', async () => {
    const { rerender } = render(<BackupCaptureReadinessPanel competitionId="competition" refreshSignal={0} />);
    fireEvent.change(await screen.findByLabelText('Maximum backup check age (seconds)'), { target: { value: '45' } });
    expect(backupCaptureReadinessService.get).toHaveBeenCalledTimes(1);
    data = { ...data, settings: { ...data.settings, mode: 'ADVISORY' }, revision: 'profile' };

    rerender(<BackupCaptureReadinessPanel competitionId="competition" refreshSignal={1} />);

    expect(await screen.findByText(/^Saved policy: ADVISORY/)).toBeInTheDocument();
    expect(backupCaptureReadinessService.get).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Maximum backup check age (seconds)')).toHaveValue(45);
    expect(screen.getByLabelText('Backup check mode')).toHaveValue('DISABLED');
  });
});
