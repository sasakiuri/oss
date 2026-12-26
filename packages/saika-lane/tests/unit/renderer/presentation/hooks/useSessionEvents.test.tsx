// SPDX-License-Identifier: Apache-2.0
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionEvents } from '@/renderer/presentation/hooks/useSessionEvents';
import { usePreferencesStore } from '@/renderer/presentation/stores/preferencesStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { ShotHistoryDto } from '@/shared/ipc/contracts';

import { emit, installMockElectronAPI, type MockedElectronAPI } from '../../../../helpers/mockElectronAPI';
import { rendererShot } from '../../../../helpers/rendererShot';

describe('useSessionEvents', () => {
  let api: MockedElectronAPI;

  beforeEach(() => {
    useSessionStore.getState().resetSession();
    usePreferencesStore.getState().applyUserPreferences({ laneNumber: 1 });
    api = installMockElectronAPI();
  });

  describe('subscription registration', () => {
    it('subscribes to 5 events on mount', () => {
      renderHook(() => useSessionEvents());

      expect(api.on.positionExtraNullified).toHaveBeenCalledTimes(1);
      expect(api.on.shotHistoryRevised).toHaveBeenCalledTimes(1);
      expect(api.on.sessionStarted).toHaveBeenCalledTimes(1);
      expect(api.on.modeSwitched).toHaveBeenCalledTimes(1);
      expect(api.on.sessionReset).toHaveBeenCalledTimes(1);
    });

    it('unsubscribes from all on unmount', () => {
      const unsubStarted = vi.fn();
      const unsubSwitched = vi.fn();
      const unsubReset = vi.fn();

      api.on.sessionStarted.mockReturnValue(unsubStarted);
      api.on.modeSwitched.mockReturnValue(unsubSwitched);
      api.on.sessionReset.mockReturnValue(unsubReset);

      const { unmount } = renderHook(() => useSessionEvents());
      unmount();

      expect(unsubStarted).toHaveBeenCalledTimes(1);
      expect(unsubSwitched).toHaveBeenCalledTimes(1);
      expect(unsubReset).toHaveBeenCalledTimes(1);
    });
  });

  describe('sessionStarted', () => {
    it('sets session ID and transitions to sighting mode', () => {
      renderHook(() => useSessionEvents());

      emit('sessionStarted', { sessionId: 'sess-123', discipline: 'AIR_RIFLE_10M' });

      const state = useSessionStore.getState();
      expect(state.currentSessionId).toBe('sess-123');
      expect(state.mode).toBe('SIGHTING');
    });

    it('preserves restored laneNumber when a new session starts', () => {
      usePreferencesStore.getState().applyUserPreferences({ laneNumber: 6 });
      renderHook(() => useSessionEvents());

      emit('sessionStarted', { sessionId: 'sess-123', discipline: 'AIR_RIFLE_10M' });

      expect(usePreferencesStore.getState().laneNumber).toBe(6);
    });
  });

  describe('modeSwitched', () => {
    it('switches the mode', () => {
      renderHook(() => useSessionEvents());

      emit('modeSwitched', { sessionId: 'sess-123', mode: 'MATCH' });

      expect(useSessionStore.getState().mode).toBe('MATCH');
    });
  });

  describe('sessionReset', () => {
    it('clears shooting data while preserving session context', () => {
      useSessionStore.setState({ currentSessionId: 'sess-123' });
      useSessionStore.getState().setMode('MATCH');
      useSessionStore.setState({ discipline: 'AIR_RIFLE_10M' });
      useSessionStore.setState({
        shots: [rendererShot({ timestamp: '2026-01-15T10:00:00Z' })],
      });

      renderHook(() => useSessionEvents());

      emit('sessionReset', { sessionId: 'sess-123' });

      const state = useSessionStore.getState();
      expect(state.currentSessionId).toBe('sess-123');
      expect(state.mode).toBe('MATCH');
      expect(state.discipline).toBe('AIR_RIFLE_10M');
      expect(state.shots).toEqual([]);
    });
  });

  describe('positionExtraNullified', () => {
    it('ignores an earlier shot history read that resolves after a nullification refresh', async () => {
      const annulled = rendererShot({ id: 'shot-annulled', shotNumber: 1, timestamp: '2026-01-15T10:00:00Z' });
      const kept = rendererShot({ id: 'shot-kept', shotNumber: 2, timestamp: '2026-01-15T10:01:00Z' });
      useSessionStore.setState({ currentSessionId: 'sess-123', shots: [annulled, kept] });

      let resolveStale!: (value: { success: true; data: ShotHistoryDto }) => void;
      let resolveFresh!: (value: { success: true; data: ShotHistoryDto }) => void;
      const history = (shots: ShotHistoryDto['shots']): ShotHistoryDto => ({
        sessionId: 'sess-123',
        discipline: 'AIR_RIFLE_10M',
        shots,
        nullifiedExtras: [],
      });
      api.session.getShotHistory
        .mockResolvedValueOnce({ success: true, data: history([annulled, kept]) })
        .mockReturnValueOnce(new Promise((resolve) => (resolveStale = resolve)))
        .mockReturnValueOnce(new Promise((resolve) => (resolveFresh = resolve)));

      renderHook(() => useSessionEvents());
      await waitFor(() => expect(api.session.getShotHistory).toHaveBeenCalledTimes(1));

      act(() => {
        emit('shotHistoryRevised', { sessionId: 'sess-123', shotIds: [annulled.id] });
        emit('positionExtraNullified', { sessionId: 'sess-123', competitionId: 'comp-1' });
      });

      await act(async () => {
        resolveFresh({ success: true, data: history([kept]) });
      });
      await waitFor(() => expect(useSessionStore.getState().shots.map((shot) => shot.id)).toEqual(['shot-kept']));

      await act(async () => {
        resolveStale({ success: true, data: history([annulled, kept]) });
      });

      expect(useSessionStore.getState().shots.map((shot) => shot.id)).toEqual(['shot-kept']);
    });
  });
});
