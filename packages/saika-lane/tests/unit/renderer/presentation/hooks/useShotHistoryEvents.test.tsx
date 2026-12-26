// SPDX-License-Identifier: Apache-2.0
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionEvents } from '@/renderer/presentation/hooks/useSessionEvents';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { ServiceError } from '@/renderer/services/createServiceMethod';
import { sessionService } from '@/renderer/services/sessionService';
import type { NullifiedExtraDto, ShotDto, ShotHistoryDto } from '@/shared/ipc/contracts';

import { emit } from '../../../../helpers/mockElectronAPI';
import { rendererShot } from '../../../../helpers/rendererShot';

vi.mock('@/renderer/services/sessionService', () => ({
  sessionService: {
    getShotHistory: vi.fn(),
  },
}));

const mockGetShotHistory = vi.mocked(sessionService.getShotHistory);

const shot = (id: string, shotNumber: number, mode: ShotDto['mode'] = 'MATCH') =>
  rendererShot({
    id,
    shotNumber,
    x: 10.5,
    y: 20.3,
    score: 102,
    timestamp: '2026-01-15T10:00:00Z',
    mode,
  });

type History = ShotHistoryDto;

function delayedHistory() {
  let resolve!: (history: History) => void;
  mockGetShotHistory.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  return (history: History) => act(async () => resolve(history));
}

describe('session history', () => {
  beforeEach(() => {
    useSessionStore.getState().resetSession();
    vi.clearAllMocks();
  });

  it('merges a delayed history reply with live shot IDs', async () => {
    useSessionStore.setState({ currentSessionId: 'saved' });
    const reply = delayedHistory();
    renderHook(() => useSessionEvents());
    act(() => useSessionStore.getState().addShot(shot('live', 1)));
    await reply({ sessionId: 'saved', discipline: 'AIR_RIFLE_10M', nullifiedExtras: [], shots: [shot('live', 1)] });
    expect(useSessionStore.getState().shots).toEqual([shot('live', 1)]);
  });

  it('drops a pending reply after unmount', async () => {
    useSessionStore.setState({ currentSessionId: 'saved' });
    const reply = delayedHistory();
    const { unmount } = renderHook(() => useSessionEvents());
    unmount();
    await reply({ sessionId: 'saved', discipline: 'AIR_RIFLE_10M', nullifiedExtras: [], shots: [shot('old', 1)] });
    expect(useSessionStore.getState().shots).toEqual([]);
  });

  it('replaces revised shots from storage without losing unrelated live shots or accepting older replies', async () => {
    const session = useSessionStore.getState();
    useSessionStore.setState({ currentSessionId: 'saved' });
    const original = shot('original', 1);
    const credited = shot('recovery', 2);
    const miss = { ...shot('miss', 3), x: null, y: null, score: 0 };
    useSessionStore.setState({ shots: [original, shot('recovery', 2, 'SIGHTING')] });
    expect(useSessionStore.getState().shots[1]).toMatchObject({ id: 'recovery', mode: 'SIGHTING', isRecorded: false });
    const stale = delayedHistory();
    renderHook(() => useSessionEvents());
    const revised = delayedHistory();
    act(() => emit('shotHistoryRevised', { sessionId: 'other', shotIds: ['original'] }));
    expect(mockGetShotHistory).toHaveBeenCalledTimes(1);
    act(() => emit('shotHistoryRevised', { sessionId: 'saved', shotIds: ['original', 'recovery', 'miss'] }));
    const live = shot('live', 4);
    act(() => session.addShot(live));
    await revised({ sessionId: 'saved', discipline: 'PISTOL_25M', nullifiedExtras: [], shots: [credited, miss] });
    await stale({ sessionId: 'saved', discipline: 'PISTOL_25M', nullifiedExtras: [], shots: [original] });
    expect(useSessionStore.getState().shots).toEqual([credited, miss, live]);
    expect(useSessionStore.getState().shots[0]).toMatchObject({ id: 'recovery', mode: 'MATCH', isRecorded: true });
  });

  it('reads nothing without a session', async () => {
    renderHook(() => useSessionEvents());
    act(() => useSessionStore.getState().resetSession());
    await waitFor(() => expect(mockGetShotHistory).not.toHaveBeenCalled());
    expect(useSessionStore.getState().shots).toEqual([]);
  });

  it('reads the history of the current session', async () => {
    useSessionStore.setState({ currentSessionId: 'session-123' });
    mockGetShotHistory.mockResolvedValue({
      sessionId: 'session-123',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [],
      shots: [shot('shot-1', 1), shot('shot-2', 2)],
    });

    renderHook(() => useSessionEvents());

    await waitFor(() => expect(useSessionStore.getState().shots).toEqual([shot('shot-1', 1), shot('shot-2', 2)]));
    expect(mockGetShotHistory).toHaveBeenCalledWith({ sessionId: 'session-123' });
  });

  it.each([
    new ServiceError('Failed to retrieve shot history', 'GET_SHOT_HISTORY_FAILED'),
    new Error('Unexpected error'),
  ])('keeps the shots when the read fails with %s', async (error) => {
    useSessionStore.setState({ currentSessionId: 'session-123' });
    mockGetShotHistory.mockRejectedValue(error);

    renderHook(() => useSessionEvents());

    await waitFor(() => expect(mockGetShotHistory).toHaveBeenCalled());
    expect(useSessionStore.getState().shots).toEqual([]);
  });

  it('reads the history when a session becomes current', async () => {
    mockGetShotHistory.mockResolvedValue({
      sessionId: 'session-new',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [],
      shots: [shot('shot-1', 1)],
    });
    renderHook(() => useSessionEvents());

    act(() => emit('sessionStarted', { sessionId: 'session-new', discipline: 'AIR_RIFLE_10M' }));

    await waitFor(() => expect(mockGetShotHistory).toHaveBeenCalledWith({ sessionId: 'session-new' }));
  });

  it('drops a reply that arrives after a session reset or a session change', async () => {
    useSessionStore.setState({ currentSessionId: 'session-1' });
    const resetReply = delayedHistory();
    renderHook(() => useSessionEvents());
    act(() => emit('sessionReset', { sessionId: 'session-1' }));
    await resetReply({
      sessionId: 'session-1',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [],
      shots: [shot('old', 1)],
    });
    expect(useSessionStore.getState().shots).toEqual([]);

    const changedReply = delayedHistory();
    act(() => emit('positionExtraNullified', { sessionId: 'session-1', competitionId: 'comp' }));
    mockGetShotHistory.mockResolvedValue({
      sessionId: 'session-2',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [],
      shots: [],
    });
    act(() => emit('sessionStarted', { sessionId: 'session-2', discipline: 'AIR_RIFLE_10M' }));
    await changedReply({
      sessionId: 'session-1',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [],
      shots: [shot('old', 1)],
    });
    expect(useSessionStore.getState().shots).toEqual([]);
  });

  it('reads the history again when a shot of the current session is nullified', async () => {
    useSessionStore.setState({ currentSessionId: 'session-1' });
    mockGetShotHistory.mockResolvedValue({
      sessionId: 'session-1',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [],
      shots: [],
    });
    renderHook(() => useSessionEvents());
    await waitFor(() => expect(mockGetShotHistory).toHaveBeenCalledTimes(1));
    const extra: NullifiedExtraDto = {
      id: 'extra-1',
      receivedAt: '2026-01-15T10:00:01Z',
      deviceScoreX10: 95,
      reportedMode: 'MATCH',
      previousPositionLabel: 'Kneeling',
      competitionContext: null,
      detail: null,
    };
    mockGetShotHistory.mockResolvedValue({
      sessionId: 'session-1',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [extra],
      shots: [],
    });

    act(() => emit('positionExtraNullified', { sessionId: 'other', competitionId: 'comp' }));
    expect(mockGetShotHistory).toHaveBeenCalledTimes(1);
    act(() => emit('positionExtraNullified', { sessionId: 'session-1', competitionId: 'comp' }));

    await waitFor(() => expect(useSessionStore.getState().nullifiedExtras).toEqual([extra]));
    expect(mockGetShotHistory).toHaveBeenCalledTimes(2);
  });

  it('keeps live shots added after the history', async () => {
    useSessionStore.setState({ currentSessionId: 'session-integration' });
    mockGetShotHistory.mockResolvedValue({
      sessionId: 'session-integration',
      discipline: 'AIR_RIFLE_10M',
      nullifiedExtras: [],
      shots: [shot('shot-1', 1)],
    });
    renderHook(() => useSessionEvents());
    await waitFor(() => expect(useSessionStore.getState().shots).toEqual([shot('shot-1', 1)]));

    act(() => useSessionStore.getState().addShot(shot('shot-2', 2)));

    expect(useSessionStore.getState().shots).toEqual([shot('shot-1', 1), shot('shot-2', 2)]);
  });
});
