// SPDX-License-Identifier: Apache-2.0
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

it('reports only the replacement screen after configuration changes between animation frames', async () => {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    frames.delete(id);
  });
  function paint() {
    const [id, frame] = frames.entries().next().value!;
    frames.delete(id);
    frame(performance.now());
  }
  const { unmount } = await act(async () => render(<Audience />));
  paint();
  value = { ...value, config: { ...value.config, revision: value.config.revision + 1 } };
  await act(async () => changed());
  expect(frames.size).toBe(1);
  paint();
  expect(window.vista.rendered).not.toHaveBeenCalled();
  paint();
  expect(window.vista.rendered).toHaveBeenCalledExactlyOnceWith(value.config.revision);

  unmount();
  await vi.advanceTimersByTimeAsync(1000);
  expect(frames.size).toBe(0);
  expect(window.vista.rendered).toHaveBeenCalledOnce();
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

function loadRunningClock() {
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
}

it('keeps a running clock confirmed when a new snapshot arrives between clock ticks', async () => {
  loadRunningClock();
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

it.each([-7500, 5000])('keeps rotating at the configured interval across a %d ms clock correction', async (jump) => {
  value.config = { ...value.config, slots: 1 };
  await act(async () => {
    render(<Audience />);
  });
  expect(screen.getByText('Page 1 / 2 · 5s per page')).toBeInTheDocument();
  vi.setSystemTime(Date.now() + jump);
  const advance = async (ms: number) => {
    await act(async () => {
      for (let n = 0; n < ms; n += 250) {
        monotonic += 250;
        await vi.advanceTimersByTimeAsync(250);
      }
    });
  };
  await advance(4750);
  expect(screen.getByText('Page 1 / 2 · 5s per page')).toBeInTheDocument();
  await advance(250);
  expect(screen.getByText('Page 2 / 2 · 5s per page')).toBeInTheDocument();
  expect(screen.getByText(/publication unconfirmed/)).toBeInTheDocument();
  await act(async () => receive());
  expect(screen.getByText('Page 2 / 2 · 5s per page')).toBeInTheDocument();
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
  value = { ...value, config: { ...value.config, revision: value.config.revision + 1 } };
  await act(async () => changed());
  expect(screen.getByText('Page 1 / 2 · 5s per page')).toBeInTheDocument();
  await advance(5000);
  expect(screen.getByText('Page 2 / 2 · 5s per page')).toBeInTheDocument();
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

async function returnToReceiptTime() {
  // An IPC refresh clones the cached snapshot. It is not a new source confirmation.
  vi.mocked(window.vista.getAudience).mockImplementation(async () => structuredClone(value));
  vi.setSystemTime(Date.now() - 2000);
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      monotonic += 250;
      await vi.advanceTimersByTimeAsync(250);
    });
  }
  expect(window.vista.getAudience).toHaveBeenCalledTimes(2);
  expect(Date.now()).toBe(value.entries[0]!.receivedAt);
}

it('does not re-confirm a cached publication when the wall clock returns to its old time', async () => {
  await act(async () => {
    render(<Audience />);
  });
  await returnToReceiptTime();
  expect(screen.getByText(/publication unconfirmed/)).toBeInTheDocument();

  // A newer revision can legitimately arrive at the same wall time after the correction.
  value = { ...value, entries: [{ ...value.entries[0]!, snapshot: publishedSnapshot(2) }] };
  await act(async () => changed());
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
});

it('keeps a pre-correction clock unconfirmed across refreshes until a new receipt', async () => {
  loadRunningClock();
  const { container } = await act(async () => render(<Audience />));
  await returnToReceiptTime();
  expect(screen.getByText('Clock unconfirmed')).toBeInTheDocument();
  expect(container.querySelector('.audience-clock')).not.toHaveClass('confirmed');
  await act(async () => {
    monotonic += 1;
    await vi.advanceTimersByTimeAsync(1);
    receive();
  });
  expect(container.querySelector('.audience-clock')).toHaveClass('confirmed');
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

function pendingRead() {
  let finish!: (state: AudienceState) => void;
  vi.mocked(window.vista.getAudience).mockReturnValueOnce(
    new Promise<AudienceState>((resolve) => {
      finish = resolve;
    }),
  );
  return finish;
}

it('shows a slow refresh and coalesces polls and source notifications into one follow-up', async () => {
  vi.mocked(performance.now).mockImplementation(() => Date.now());
  const first = pendingRead();
  const second = pendingRead();
  const third = pendingRead();
  await act(async () => {
    render(<Audience />);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100);
    for (let i = 0; i < 20; i++) changed();
  });
  expect(window.vista.getAudience).toHaveBeenCalledTimes(1);
  await act(async () => first(value));
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
  expect(window.vista.getAudience).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
    second({ ...value, entries: [] });
  });
  expect(window.vista.getAudience).toHaveBeenCalledTimes(3);
  expect(screen.getByText('Waiting for standings')).toBeInTheDocument();
  await act(async () => third(value));
  expect(screen.getByText('Competition ranking · Official')).toBeInTheDocument();
});

it('discards queued notifications if the audience unmounts during a read', async () => {
  const finish = pendingRead();
  const view = await act(async () => render(<Audience />));
  act(() => changed());
  view.unmount();
  await act(async () => finish(value));
  expect(window.vista.getAudience).toHaveBeenCalledTimes(1);
  expect(window.vista.rendered).not.toHaveBeenCalled();
});
