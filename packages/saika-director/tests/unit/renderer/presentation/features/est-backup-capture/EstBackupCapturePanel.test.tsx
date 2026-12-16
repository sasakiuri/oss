import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EstBackupCapturePanel } from '@/renderer/presentation/features/est-backup-capture/EstBackupCapturePanel';
import { estBackupVerificationService } from '@/renderer/services';
import type { EstBackupCaptureStatusDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', () => ({
  estBackupVerificationService: {
    getCapture: vi.fn(),
    startCapture: vi.fn(),
    stopCapture: vi.fn(),
    checkCapture: vi.fn(),
    resumeCapture: vi.fn(),
    forgetCapture: vi.fn(),
  },
}));
let state: EstBackupCaptureStatusDto;
beforeEach(() => {
  vi.clearAllMocks();
  state = {
    eventId: 'event',
    runId: null,
    state: 'STOPPED',
    sourceLabel: null,
    intervalMilliseconds: null,
    snapshotMode: null,
    resumeOnStartup: false,
    canResume: false,
    checkedAt: null,
    capturedAt: null,
    retainedSourceCheckedAt: null,
    sourceId: null,
    error: null,
  };
  vi.mocked(estBackupVerificationService.getCapture).mockImplementation(async () => ok(state));
});
describe('backup capture status polling', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls every two seconds, drops a poll answered during a command and polls at once after it', async () => {
    vi.useFakeTimers();
    state = { ...state, canResume: true, sourceLabel: 'feed.csv' };
    render(<EstBackupCapturePanel eventId="event" onCaptured={vi.fn()} />);
    await act(async () => {});
    expect(estBackupVerificationService.getCapture).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(estBackupVerificationService.getCapture).toHaveBeenCalledTimes(2);

    let answerPoll!: () => void;
    vi.mocked(estBackupVerificationService.getCapture).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerPoll = () => resolve(ok({ ...state, sourceLabel: 'older poll' }));
        }),
    );
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(estBackupVerificationService.getCapture).toHaveBeenCalledTimes(3);
    let answerResume!: () => void;
    vi.mocked(estBackupVerificationService.resumeCapture).mockReturnValueOnce(
      new Promise((resolve) => {
        answerResume = () => resolve(ok({ ...state, state: 'WAITING', runId: 'run', sourceLabel: 'resumed' }));
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume saved source' }));
    await act(async () => answerPoll());
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(estBackupVerificationService.getCapture).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/older poll/)).not.toBeInTheDocument();

    state = { ...state, state: 'WAITING', runId: 'run', sourceLabel: 'polled after the command' };
    await act(async () => answerResume());
    expect(estBackupVerificationService.getCapture).toHaveBeenCalledTimes(4);
    await act(async () => {});
    expect(screen.getByText(/polled after the command/)).toBeInTheDocument();
  });
});

describe('backup capture controls', () => {
  it('uses the selected mapping, refreshes retained sources and stops only the displayed run', async () => {
    const mapping = {
      delimiter: ';' as const,
      decimalSeparator: ',' as const,
      keyColumn: 'Bib',
      totalScoreColumn: 'Score',
      rankColumn: null,
    };
    vi.mocked(estBackupVerificationService.startCapture).mockImplementation(async () => {
      state = { ...state, state: 'WAITING', runId: 'run', sourceLabel: 'feed.csv', intervalMilliseconds: 2000 };
      return ok(state);
    });
    vi.mocked(estBackupVerificationService.checkCapture).mockImplementation(async () => {
      state = { ...state, state: 'READY', sourceId: 'source', capturedAt: '2026-09-09T00:00:00Z' };
      return ok(state);
    });
    vi.mocked(estBackupVerificationService.stopCapture).mockImplementation(async () => {
      state = { ...state, state: 'STOPPED' };
      return ok(state);
    });
    const onCaptured = vi.fn();
    render(<EstBackupCapturePanel eventId="event" mapping={mapping} onCaptured={onCaptured} />);
    await screen.findByText(/STOPPED/);
    fireEvent.change(screen.getByLabelText('Check interval (seconds)'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Choose source and start capture' }));
    await screen.findByRole('button', { name: 'Stop capture' });
    expect(estBackupVerificationService.startCapture).toHaveBeenCalledWith({
      eventId: 'event',
      intervalMilliseconds: 2000,
      snapshotMode: 'STABLE_READS',
      resumeOnStartup: false,
      mapping,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check source now' }));
    await waitFor(() => expect(onCaptured).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Stop capture' }));
    await screen.findByText(/STOPPED/);
    expect(estBackupVerificationService.stopCapture).toHaveBeenCalledWith({ eventId: 'event', runId: 'run' });
  });
  it('shows capture failures without hiding the last retained snapshot time', async () => {
    state = {
      ...state,
      state: 'ERROR',
      runId: 'run',
      sourceLabel: 'feed.csv',
      sourceId: 'source',
      capturedAt: '2026-09-09T00:00:00Z',
      error: 'Source offline',
    };
    render(<EstBackupCapturePanel eventId="event" onCaptured={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Source offline');
    expect(screen.getByRole('status')).toHaveTextContent('Last retained:');
    expect(screen.getByRole('button', { name: 'Stop capture' })).toBeEnabled();
  });

  it('passes the explicit complete-files choice to a new capture', async () => {
    vi.mocked(estBackupVerificationService.startCapture).mockResolvedValue(ok(state));
    render(<EstBackupCapturePanel eventId="event" onCaptured={vi.fn()} />);
    await screen.findByText(/STOPPED/);
    fireEvent.change(screen.getByLabelText('Snapshot mode'), { target: { value: 'COMPLETE_FILES' } });
    fireEvent.click(screen.getByRole('button', { name: 'Choose source and start capture' }));
    await waitFor(() =>
      expect(estBackupVerificationService.startCapture).toHaveBeenCalledWith({
        eventId: 'event',
        intervalMilliseconds: 5000,
        snapshotMode: 'COMPLETE_FILES',
        resumeOnStartup: false,
      }),
    );
  });

  it('resumes saved settings without requiring a new file selection', async () => {
    state = { ...state, canResume: true, sourceLabel: 'saved.csv' };
    vi.mocked(estBackupVerificationService.resumeCapture).mockResolvedValue(
      ok({ ...state, runId: 'resumed', state: 'WAITING' }),
    );
    render(<EstBackupCapturePanel eventId="event" onCaptured={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resume saved source' }));
    await waitFor(() => expect(estBackupVerificationService.resumeCapture).toHaveBeenCalledWith({ eventId: 'event' }));
    expect(estBackupVerificationService.startCapture).not.toHaveBeenCalled();
  });

  it('opts in to automatic restart only when the operator selects it', async () => {
    vi.mocked(estBackupVerificationService.startCapture).mockResolvedValue(ok(state));
    render(<EstBackupCapturePanel eventId="event" onCaptured={vi.fn()} />);
    await screen.findByText(/STOPPED/);
    fireEvent.click(screen.getByLabelText('Resume automatically after restarting Director'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose source and start capture' }));
    await waitFor(() =>
      expect(estBackupVerificationService.startCapture).toHaveBeenCalledWith(
        expect.objectContaining({ resumeOnStartup: true }),
      ),
    );
  });

  it('shows a failed status read and a failed capture command as error text', async () => {
    vi.mocked(estBackupVerificationService.getCapture).mockResolvedValueOnce(fail('Capture status is unavailable'));
    const { unmount } = render(<EstBackupCapturePanel eventId="event" onCaptured={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Error: Capture status is unavailable$/);
    unmount();

    vi.mocked(estBackupVerificationService.startCapture).mockResolvedValue(fail('No source file was chosen'));
    render(<EstBackupCapturePanel eventId="event" onCaptured={vi.fn()} />);
    await screen.findByText(/STOPPED/);
    // Keep the next status refresh pending so that it cannot clear the command error.
    vi.mocked(estBackupVerificationService.getCapture).mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Choose source and start capture' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Error: No source file was chosen$/);
  });
});
