// SPDX-License-Identifier: Apache-2.0
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EventBusProvider } from '@/renderer/events/EventBusProvider';
import { FinalBoardScreen } from '@/renderer/presentation/features/boards/FinalBoardScreen';
import { RankingBoardScreen } from '@/renderer/presentation/features/boards/RankingBoardScreen';
import { TargetBoardScreen } from '@/renderer/presentation/features/boards/TargetBoardScreen';
import { useFinalBoardLanes } from '@/renderer/presentation/features/boards/useBoardLanes';
import { boardService, laneControlService, mqttService } from '@/renderer/services';
import type { SpectatorClockReading } from '@/shared/ipc/contracts/board.contract';

import { TestEventBus } from '../../../../../helpers/renderer/TestEventBus';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';
import { deferred, lane } from './fixtures';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const { getLiveRanking, getSpectatorClock } = vi.mocked(boardService);
const { getAll } = vi.mocked(laneControlService);
const { getControlState } = vi.mocked(mqttService);

const clock: SpectatorClockReading = {
  workspaceId: 'workspace',
  meetId: 'meet',
  ownerNodeId: 'node',
  runId: 'run',
  durationSeconds: 65,
  startedAt: '2026-09-01T10:00:00.000Z',
  finishedAt: null,
};

async function advance(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('Live boards', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse(clock.startedAt!) + 500);
    getControlState.mockResolvedValue(fail('Offline'));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps the target range in channel order, limits it to eight cards and applies timer events by Lane', async () => {
    const bus = new TestEventBus();
    const lanes = Array.from({ length: 11 }, (_, index) => lane({ id: String(index), channel: index + 1 }));
    getAll.mockResolvedValue(ok(lanes.reverse()));
    render(
      <EventBusProvider bus={bus}>
        <TargetBoardScreen config={{ type: 'target-board', laneRange: { from: 2, to: 10 } }} />
      </EventBusProvider>,
    );
    await advance();
    expect(screen.getAllByText(/^CH/).map((element) => element.textContent)).toEqual([
      'CH02',
      'CH03',
      'CH04',
      'CH05',
      'CH06',
      'CH07',
      'CH08',
      'CH09',
    ]);
    act(() => bus.emit('laneTimerTick', { laneId: '1', remainingTime: 30, phase: 'ACTIVE' }));
    expect(screen.getByText('ACTIVE')).toBeInTheDocument();
    expect(screen.getAllByText('IDLE')).toHaveLength(7);
    expect(getAll).toHaveBeenCalledOnce();
  });

  it('applies a tick and an expiry to their own finalists without reloading the board', async () => {
    const bus = new TestEventBus();
    const first = lane({ id: 'left', roundType: 'Final', unifiedPhase: 'SHOOTOFF', remainingTime: 12 });
    getAll.mockResolvedValue(ok([first, { ...first, id: 'right', channel: 2, remainingTime: 30 }]));
    const { result } = renderHook(useFinalBoardLanes, {
      wrapper: ({ children }) => <EventBusProvider bus={bus}>{children}</EventBusProvider>,
    });
    await advance();
    expect(result.current.laneControls.map((entry) => entry.remainingTime)).toEqual([12, 30]);

    act(() => {
      bus.emit('laneTimerTick', { laneId: 'right', phase: 'ACTIVE', remainingTime: 29 });
      bus.emit('laneTimerExpired', { laneId: 'left', phase: 'ACTIVE' });
    });
    await advance(300);
    expect(result.current.laneControls).toMatchObject([
      { id: 'left', remainingTime: 0 },
      { id: 'right', remainingTime: 29 },
    ]);
    expect(getAll).toHaveBeenCalledOnce();
  });

  it('derives shoot-off rounds from active finalists and only reloads relevant patches', async () => {
    const bus = new TestEventBus();
    const finalist = lane({ roundType: 'Final', unifiedPhase: 'SHOOTOFF', shootoffShots: [9, 10] });
    getAll.mockResolvedValueOnce(
      ok([
        finalist,
        { ...finalist, id: 'out', channel: 2, eliminated: true, shootoffShots: [9, 9, 9] },
        lane({ id: 'idle', channel: 3, roundType: 'Final' }),
      ]),
    );
    render(
      <EventBusProvider bus={bus}>
        <FinalBoardScreen />
      </EventBusProvider>,
    );
    await advance();
    expect(screen.getByText('Shootoff in progress - Round 2')).toBeInTheDocument();
    expect(screen.getByText('Targets: 1')).toBeInTheDocument();
    expect(screen.getByText('1 athletes remaining')).toBeInTheDocument();
    expect(screen.queryByText('CH03')).toBeNull();
    act(() => bus.emit('boardLanesChanged', { fields: ['remainingTime'] }));
    await advance(300);
    expect(getAll).toHaveBeenCalledOnce();
    getAll.mockResolvedValueOnce(ok([{ ...finalist, unifiedPhase: 'FINISHED' }]));
    act(() => bus.emit('boardLanesChanged', { fields: ['unifiedPhase'] }));
    await advance(300);
    expect(screen.getByText('Finished')).toBeInTheDocument();
    expect(screen.queryByText(/Shootoff in progress/)).toBeNull();
    expect(getAll).toHaveBeenCalledTimes(2);
  });

  it('polls the selected spectator run, discards old responses and releases the timer on close', async () => {
    const bus = new TestEventBus();
    const board = (spectatorRunId: string) => (
      <EventBusProvider bus={bus}>
        <RankingBoardScreen config={{ type: 'ranking-board', spectatorRunId }} />
      </EventBusProvider>
    );
    getLiveRanking.mockResolvedValue(
      ok([
        {
          rank: 1,
          laneId: 'lane',
          channel: 1,
          playerName: 'Alex',
          affiliation: 'Club',
          seriesScores: [9],
          totalScore: 9,
          average: 9,
          shotCount: 1,
          phase: 'ACTIVE',
        },
      ]),
    );
    const old = deferred<ReturnType<typeof ok<SpectatorClockReading>>>();
    getSpectatorClock
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(ok(clock))
      .mockRejectedValueOnce(new Error('Disconnected'))
      .mockResolvedValueOnce(ok({ ...clock, runId: 'other' }))
      .mockResolvedValueOnce(ok({ ...clock, startedAt: null }))
      .mockResolvedValueOnce(ok({ ...clock, finishedAt: clock.startedAt }));
    const view = render(board('old'));
    await advance();
    expect(screen.getByText('Average')).toBeInTheDocument();
    expect(getControlState).not.toHaveBeenCalled();
    view.rerender(board('run'));
    await advance();
    expect(screen.getByText('1:05')).toBeInTheDocument();
    old.resolve(ok({ ...clock, runId: 'old' }));
    await advance(499);
    expect(screen.getByText('RUNNING')).toBeInTheDocument();
    await advance(1);
    expect(screen.getByText(/REGISTER OFFLINE/)).toBeInTheDocument();
    await advance(500);
    expect(screen.getByText(/REGISTER OFFLINE/)).toBeInTheDocument();
    await advance(500);
    expect(screen.getByText('IDLE')).toBeInTheDocument();
    await advance(500);
    expect(screen.getByText('FINISHED')).toBeInTheDocument();
    view.unmount();
    await advance(1000);
    expect(getSpectatorClock).toHaveBeenCalledTimes(6);
    expect(bus.getSubscriptionCount()).toBe(0);
  });
});
