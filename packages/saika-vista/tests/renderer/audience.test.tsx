// SPDX-License-Identifier: MIT
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { Audience } from '../../src/renderer/Audience';
import type { AudienceState } from '../../src/shared/model';
import { publishedSnapshot, screenConfig, snapshot } from '../fixtures';

let value: AudienceState;
let changed: () => void;
let monotonic: number;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(10000);
  monotonic = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
  changed = () => {};
  value = {
    config: { ...screenConfig(), view: 'final' },
    entries: [{ snapshot: publishedSnapshot(), state: 'live', receivedAt: Date.now(), error: null }],
    identifyUntil: 0,
    saved: false,
  };
  window.vista = {
    getState: vi.fn(),
    command: vi.fn(),
    discover: vi.fn(),
    getAudience: vi.fn(async () => value),
    rendered: vi.fn(async () => {}),
    onChange: (callback) => {
      changed = callback;
      return () => {};
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function receive() {
  const entry = value.entries[0]!;
  const now = Date.now();
  value = {
    ...value,
    entries: [{ ...entry, receivedAt: now, snapshot: { ...entry.snapshot, capturedAt: now } }],
  };
  changed();
}

it('acknowledges rendering only after animation frames run', async () => {
  value = { ...value, config: { ...value.config, standby: true }, entries: [] };
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
  await act(async () => {
    render(<Audience />);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(window.vista.rendered).not.toHaveBeenCalled();
  expect(frames).toHaveLength(1);
  frames.shift()!(performance.now());
  frames.shift()!(performance.now());
  expect(window.vista.rendered).toHaveBeenCalledWith(value.config.revision);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(window.vista.rendered).toHaveBeenCalledTimes(1);
  expect(frames).toHaveLength(1);
});

it('keeps publication confirmed when a new snapshot arrives between clock ticks', async () => {
  await act(async () => {
    render(<Audience />);
  });
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
  await act(async () => {
    monotonic += 100;
    await vi.advanceTimersByTimeAsync(100);
  });
  await act(async () => receive());
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
  expect(screen.queryByText(/publication unconfirmed/)).not.toBeInTheDocument();
});

it('keeps a running clock confirmed when a new snapshot arrives between clock ticks', async () => {
  const current = snapshot();
  current.clock = {
    generation: 'clock-one',
    revision: 1,
    state: 'running',
    remainingMs: 60000,
    sampledAt: Date.now(),
    label: 'Match time',
  };
  value = { ...value, entries: [{ ...value.entries[0]!, snapshot: current }] };
  const { container } = await act(async () => render(<Audience />));
  expect(container.querySelector('.audience-clock')).toHaveClass('confirmed');
  await act(async () => {
    monotonic += 100;
    await vi.advanceTimersByTimeAsync(100);
  });
  await act(async () => receive());
  expect(container.querySelector('.audience-clock')).toHaveClass('confirmed');
  expect(screen.queryByText('Clock unconfirmed')).not.toBeInTheDocument();
});

it.each([-2000, 2000])('requires fresh confirmation after a %d ms wall-clock jump', async (jump) => {
  await act(async () => {
    render(<Audience />);
  });
  await act(async () => {
    vi.setSystemTime(Date.now() + jump);
    monotonic += 250;
    await vi.advanceTimersByTimeAsync(250);
  });
  expect(screen.queryByText('Competition ranking · Official')).not.toBeInTheDocument();
  expect(screen.getByText(/publication unconfirmed/)).toBeInTheDocument();
  await act(async () => changed());
  expect(screen.queryByText('Competition ranking · Official')).not.toBeInTheDocument();
  await act(async () => {
    monotonic += 1;
    await vi.advanceTimersByTimeAsync(1);
  });
  await act(async () => receive());
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
});

it('pauses live data when a scheduled refresh fails and shows it again once a refresh succeeds', async () => {
  // Monotonic time follows the wall clock, so only the failed refresh can leave the publication unconfirmed.
  vi.mocked(performance.now).mockImplementation(() => Date.now());
  await act(async () => {
    render(<Audience />);
  });
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
  vi.mocked(window.vista.getAudience).mockRejectedValueOnce(new Error('Vista main process is busy'));

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });

  expect(window.vista.getAudience).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Competition ranking · Official')).not.toBeInTheDocument();
  expect(screen.getByText('Updates paused · publication unconfirmed')).toBeInTheDocument();

  await act(async () => receive());

  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
  expect(screen.queryByText(/publication unconfirmed/)).not.toBeInTheDocument();
});

it('keeps the standby screen when the first refresh fails', async () => {
  vi.mocked(window.vista.getAudience).mockRejectedValueOnce(new Error('Vista main process is busy'));
  await act(async () => {
    render(<Audience />);
  });

  expect(screen.getByRole('heading', { name: 'Preparing the display' })).toBeInTheDocument();
  expect(window.vista.rendered).not.toHaveBeenCalled();
});
