// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { TimerDisplay } from '@/renderer/presentation/components/side-panel/TimerDisplay';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';

describe('TimerDisplay', () => {
  beforeEach(() => {
    useCompetitionStore.getState().resetCompetition();
    useDirectorMembershipStore.setState({ membership: { competitionId: 'run', revision: 1 } });
  });

  it('renders nothing during IDLE phase', () => {
    const { container } = render(<TimerDisplay />);
    expect(container.innerHTML).toBe('');
  });

  it('shows Director waiting instead of the stale saved clock after the last series', () => {
    useCompetitionStore.setState({
      competitionId: 'run',
      phase: 'SERIES_COMPLETE',
      remainingSeconds: 4500,
      totalSeconds: 4500,
      isTimerExpired: false,
      waitingForDirector: true,
    });
    render(<TimerDisplay />);
    expect(screen.getByText('Waiting for Director')).toBeInTheDocument();
    expect(screen.queryByText('75:00')).not.toBeInTheDocument();
  });

  it('keeps a running stage clock visible between series', () => {
    useCompetitionStore.setState({
      competitionId: 'run',
      phase: 'SERIES_COMPLETE',
      remainingSeconds: 600,
      totalSeconds: 4500,
    });
    render(<TimerDisplay />);
    expect(screen.getByText('10:00')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for Director')).not.toBeInTheDocument();
  });

  it('shows zero after Director expiry even when the aggregate had a stale clock', () => {
    useCompetitionStore.setState({
      competitionId: 'run',
      phase: 'SERIES_COMPLETE',
      remainingSeconds: 4500,
      totalSeconds: 4500,
      waitingForDirector: true,
      isTimerExpired: true,
    });
    render(<TimerDisplay />);
    expect(screen.getByText('00:00')).toBeInTheDocument();
    expect(screen.queryByText('Waiting for Director')).not.toBeInTheDocument();
  });

  it('displays the timer during ACTIVE phase (derived from remainingSeconds)', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 300,
      totalSeconds: 300,
    });

    render(<TimerDisplay />);

    expect(screen.getByText('05:00')).toBeInTheDocument();
  });

  it('applies the blue class when more than 60 seconds remain', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 120,
      totalSeconds: 300,
    });

    render(<TimerDisplay />);

    const timerText = screen.getByText('02:00');
    expect(timerText.className).toContain('text-blue-400');
  });

  it('applies the yellow class when 60 seconds or fewer remain', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 50,
      totalSeconds: 300,
    });

    render(<TimerDisplay />);

    const timerText = screen.getByText('00:50');
    expect(timerText.className).toContain('text-yellow-500');
  });

  it('applies the red class when 30 seconds or fewer remain', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 25,
      totalSeconds: 300,
    });

    render(<TimerDisplay />);

    const timerText = screen.getByText('00:25');
    expect(timerText.className).toContain('text-red-500');
  });

  it('applies the red class when 0 seconds remain', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 0,
      totalSeconds: 300,
    });

    render(<TimerDisplay />);

    const timerText = screen.getByText('00:00');
    expect(timerText.className).toContain('text-red-500');
  });

  it('displays the progress bar', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 150,
      totalSeconds: 300,
    });

    const { container } = render(<TimerDisplay />);

    const progressBar = container.querySelector('[style]');
    expect(progressBar).not.toBeNull();
    expect(progressBar!.getAttribute('style')).toContain('width: 50%');
  });

  it('sets the progress bar width to 0% when totalSeconds is 0', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 0,
      totalSeconds: 0,
    });

    const { container } = render(<TimerDisplay />);

    const progressBar = container.querySelector('[style]');
    expect(progressBar).not.toBeNull();
    expect(progressBar!.getAttribute('style')).toContain('width: 0%');
  });

  it('displays the timer during SERIES_COMPLETE phase', () => {
    useCompetitionStore.setState({
      phase: 'SERIES_COMPLETE',
      remainingSeconds: 0,
      totalSeconds: 300,
    });

    render(<TimerDisplay />);

    expect(screen.getByText('00:00')).toBeInTheDocument();
  });

  it('displays the timer during FINISHED phase', () => {
    useCompetitionStore.setState({
      phase: 'FINISHED',
      remainingSeconds: 0,
      totalSeconds: 300,
    });

    render(<TimerDisplay />);

    expect(screen.getByText('00:00')).toBeInTheDocument();
  });

  it('shows an explicit STOP badge while the Lane timer is paused', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 240,
      totalSeconds: 600,
      interruption: {
        interruptionId: '22222222-2222-4222-8222-222222222222',
        status: 'PAUSED',
        remainingSeconds: 240,
        unlimitedSightingShots: false,
        restartHold: false,
      },
    });

    render(<TimerDisplay />);
    expect(screen.getByText('STOP — INTERRUPTED')).toBeInTheDocument();
  });

  it('distinguishes authorized sighting shots from a STOP state', () => {
    useCompetitionStore.setState({
      phase: 'ACTIVE',
      remainingSeconds: 540,
      totalSeconds: 540,
      interruption: {
        interruptionId: '22222222-2222-4222-8222-222222222222',
        status: 'SIGHTING',
        remainingSeconds: 540,
        unlimitedSightingShots: true,
        restartHold: false,
      },
    });

    render(<TimerDisplay />);
    expect(screen.getByText('AUTHORIZED SIGHTING')).toBeInTheDocument();
  });
});
