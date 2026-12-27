// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { _resetAudioPlaybackForTest } from '@/renderer/presentation/hooks/useAudioPlayback';
import { useEventSubscriptions } from '@/renderer/presentation/hooks/useEventSubscriptions';
import { useConnectionStore } from '@/renderer/presentation/stores/connectionStore';
import { useFinalCueStore } from '@/renderer/presentation/stores/finalCueStore';
import { CLEAR_SAFETY_STATE, useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';

import { emit, installMockElectronAPI, type MockedElectronAPI } from '../../../../helpers/mockElectronAPI';
import { rendererShot } from '../../../../helpers/rendererShot';
import { stubShotAudio } from '../../../../helpers/shotAudio';

// Mock shot sound asset
vi.mock('@/assets/sounds/shot.wav', () => ({
  default: 'mock-shot-sound.wav',
}));

describe('useEventSubscriptions', () => {
  let api: MockedElectronAPI;
  let audio: ReturnType<typeof stubShotAudio>;

  beforeEach(() => {
    _resetAudioPlaybackForTest();
    useSessionStore.getState().resetSession();
    useConnectionStore.getState().disconnect();
    useSafetyStopStore.setState(useSafetyStopStore.getInitialState());
    useFinalCueStore.getState().setCue('00000000-0000-4000-8000-000000000000', null);
    api = installMockElectronAPI();
    audio = stubShotAudio();
  });

  afterEach(() => {
    _resetAudioPlaybackForTest();
    vi.unstubAllGlobals();
  });

  describe('event subscription registration', () => {
    it('registers all event listeners on mount', () => {
      renderHook(() => useEventSubscriptions());

      expect(api.on.sessionStarted).toHaveBeenCalledTimes(1);
      expect(api.on.modeSwitched).toHaveBeenCalledTimes(1);
      expect(api.on.sessionReset).toHaveBeenCalledTimes(1);
      expect(api.on.connectionStatusChanged).toHaveBeenCalledTimes(1);
      expect(api.on.shotRecorded).toHaveBeenCalledTimes(1);
      expect(api.on.competitionStateChanged).toHaveBeenCalledTimes(1);
      expect(api.on.competitionCueChanged).toHaveBeenCalledTimes(1);
      // The settings dialog follows the update state itself (useGeneralSettingsTab).
      expect(api.on.updateStateChanged).not.toHaveBeenCalled();
    });

    it('unregisters all event listeners on unmount', () => {
      const unsubSessionStarted = vi.fn();
      const unsubModeSwitched = vi.fn();
      const unsubSessionReset = vi.fn();
      const unsubConnectionStatusChanged = vi.fn();
      const unsubShotRecorded = vi.fn();
      const unsubCompetitionCueChanged = vi.fn();

      api.on.sessionStarted.mockReturnValue(unsubSessionStarted);
      api.on.modeSwitched.mockReturnValue(unsubModeSwitched);
      api.on.sessionReset.mockReturnValue(unsubSessionReset);
      api.on.connectionStatusChanged.mockReturnValue(unsubConnectionStatusChanged);
      api.on.shotRecorded.mockReturnValue(unsubShotRecorded);
      api.on.competitionCueChanged.mockReturnValue(unsubCompetitionCueChanged);

      const { unmount } = renderHook(() => useEventSubscriptions());

      unmount();

      expect(unsubSessionStarted).toHaveBeenCalledTimes(1);
      expect(unsubModeSwitched).toHaveBeenCalledTimes(1);
      expect(unsubSessionReset).toHaveBeenCalledTimes(1);
      expect(unsubConnectionStatusChanged).toHaveBeenCalledTimes(1);
      expect(unsubShotRecorded).toHaveBeenCalledTimes(1);
      expect(unsubCompetitionCueChanged).toHaveBeenCalledTimes(1);
    });
  });

  describe('competitionCueChanged event', () => {
    const competitionId = '11111111-1111-4111-8111-111111111111';
    const cue = {
      schemaVersion: 1 as const,
      competitionId,
      runId: '22222222-2222-4222-8222-222222222222',
      cueId: '33333333-3333-4333-8333-333333333333',
      confirmationEntryId: '44444444-4444-4444-8444-444444444444',
      branch: 'MAIN' as const,
      iteration: 0,
      stepId: 'final-single-1',
      actor: 'CRO' as const,
      kind: 'COMMAND' as const,
      text: 'START',
      ruleReference: 'ISSF 6.17',
      effect: { type: 'OPEN_FIRING' as const, purpose: 'MATCH' as const },
      publishedAt: '2026-09-02T09:00:00.000Z',
    };

    it('stores the active Final command cue', () => {
      renderHook(() => useEventSubscriptions());
      act(() => emit('competitionCueChanged', { competitionId, cue }));

      expect(useFinalCueStore.getState()).toMatchObject({ competitionId, cue });
    });

    it.each(['STOPPED', 'STOP_REQUEST_UNRECORDED'] as const)(
      'discards previous and incoming commands on %s',
      (status) => {
        renderHook(() => useEventSubscriptions());
        act(() => emit('competitionCueChanged', { competitionId, cue }));
        act(() => emit('safetyStopChanged', { ...CLEAR_SAFETY_STATE, status }));
        expect(useFinalCueStore.getState().cue).toBeNull();
        act(() => emit('competitionCueChanged', { competitionId, cue }));
        act(() => emit('safetyStopChanged', { ...CLEAR_SAFETY_STATE, clearedAt: '2026-09-02T09:01:00.000Z' }));
        expect(useFinalCueStore.getState().cue).toBeNull();
      },
    );

    it('invalidates a retained cue when the initial clearance arrives and ignores redelivery until a fresh command', async () => {
      const clearedAt = '2026-09-02T09:01:00.000Z';
      api.mqtt.getSafetyState.mockResolvedValue({ success: true, data: { ...CLEAR_SAFETY_STATE, clearedAt } });
      renderHook(() => useEventSubscriptions());
      await act(async () => {
        emit('competitionCueChanged', { competitionId, cue });
      });
      expect(useFinalCueStore.getState().cue).toBeNull();
      act(() => emit('competitionCueChanged', { competitionId, cue }));
      act(() => emit('competitionCueChanged', { competitionId, cue: { ...cue, publishedAt: clearedAt } }));
      expect(useFinalCueStore.getState().cue).toBeNull();
      const fresh = { ...cue, publishedAt: '2026-09-02T09:01:00.001Z' };
      act(() => emit('competitionCueChanged', { competitionId, cue: fresh }));
      expect(useFinalCueStore.getState().cue).toEqual(fresh);
      act(() => emit('competitionCueChanged', { competitionId, cue: null }));
      expect(useFinalCueStore.getState().cue).toBeNull();
    });
  });

  describe('sessionStarted event', () => {
    it('updates the store on sessionStarted event', () => {
      renderHook(() => useEventSubscriptions());

      emit('sessionStarted', {
        sessionId: 'session-abc',
        discipline: 'AIR_RIFLE_10M',
      });

      const sessionState = useSessionStore.getState();
      expect(sessionState.currentSessionId).toBe('session-abc');
      expect(sessionState.mode).toBe('SIGHTING');
    });
  });

  describe('modeSwitched event', () => {
    it('updates the store on modeSwitched event', () => {
      renderHook(() => useEventSubscriptions());

      emit('modeSwitched', {
        sessionId: 'session-abc',
        mode: 'MATCH',
      });

      const sessionState = useSessionStore.getState();
      expect(sessionState.mode).toBe('MATCH');
    });
  });

  describe('sessionReset event', () => {
    it('clears shooting data while preserving session context on sessionReset', () => {
      useSessionStore.setState({ currentSessionId: 'session-abc' });
      useSessionStore.getState().setMode('MATCH');
      useSessionStore.setState({ shots: [rendererShot({ timestamp: '2026-01-15T10:00:00Z' })] });

      renderHook(() => useEventSubscriptions());

      emit('sessionReset', {
        sessionId: 'session-abc',
      });

      const sessionState = useSessionStore.getState();
      expect(sessionState.currentSessionId).toBe('session-abc');
      expect(sessionState.mode).toBe('MATCH');
      expect(sessionState.shots).toEqual([]);
    });
  });

  describe('connectionStatusChanged event', () => {
    it('updates the store on connected event', () => {
      useConnectionStore.setState({ deviceId: 'MT201' });

      renderHook(() => useEventSubscriptions());

      emit('connectionStatusChanged', {
        connectionId: 'conn-123',
        status: 'connected',
        manufacturer: 'KOHTO',
        portPath: '/dev/ttyUSB0',
      });

      const connectionState = useConnectionStore.getState();
      expect(connectionState.status).toBe('connected');
      expect(connectionState.connectionId).toBe('conn-123');

      expect(connectionState.deviceId).toBe('MT201');
    });

    it('resets the store on disconnected event', () => {
      useConnectionStore.getState().setConnection('conn-123', 'MT201');

      renderHook(() => useEventSubscriptions());

      emit('connectionStatusChanged', {
        connectionId: 'conn-123',
        status: 'disconnected',
        reason: 'Device removed',
      });

      const connectionState = useConnectionStore.getState();
      expect(connectionState.status).toBe('disconnected');
      expect(connectionState.connectionId).toBeNull();

      expect(connectionState.deviceId).toBeNull();
    });

    it('does not update the store on connected event without manufacturer', () => {
      renderHook(() => useEventSubscriptions());

      emit('connectionStatusChanged', {
        connectionId: 'conn-123',
        status: 'connected',
      });

      const connectionState = useConnectionStore.getState();
      expect(connectionState.status).toBe('disconnected');
      expect(connectionState.connectionId).toBeNull();

      expect(connectionState.deviceId).toBeNull();
    });
  });

  describe('shotRecorded event', () => {
    it.each([false, true])(
      'delivers a sighting DTO unchanged, including an explicit recorded flag of %s',
      (isRecorded) => {
        renderHook(() => useEventSubscriptions());
        // Test forwarding even if a producer explicitly sets a flag inconsistent with the mode.
        const shot = rendererShot({
          x: 0.5,
          y: -0.3,
          score: 102,
          timestamp: '2026-02-15T10:00:00Z',
          mode: 'SIGHTING',
          ...(isRecorded ? { isRecorded: true } : {}),
        });
        emit('shotRecorded', { sessionId: 'session-abc', shot });

        const sessionState = useSessionStore.getState();
        expect(sessionState.shots).toHaveLength(1);
        expect(sessionState.shots[0]).toEqual({
          id: 'shot-1',
          shotNumber: 1,
          x: 0.5,
          y: -0.3,
          score: 102,
          timestamp: '2026-02-15T10:00:00Z',
          mode: 'SIGHTING',
          isRecorded,
          innerTen: false,
        });
      },
    );

    it('does not play shot sound on shotRecorded (played on shotReceived instead)', async () => {
      useConnectionStore.setState({ deviceId: 'MT201' });

      renderHook(() => useEventSubscriptions());
      await audio.flushAudioLoad();

      audio.start.mockClear();

      emit('shotRecorded', {
        sessionId: 'session-abc',
        shot: rendererShot({ x: 0.5, y: -0.3, score: 102, timestamp: '2026-02-15T10:00:00Z' }),
      });

      expect(audio.start).not.toHaveBeenCalled();
    });
  });

  describe('shotReceived event (low-latency audio playback)', () => {
    it('plays shot sound for MT201 device', async () => {
      useConnectionStore.setState({ deviceId: 'MT201' });

      renderHook(() => useEventSubscriptions());
      await audio.flushAudioLoad();

      audio.start.mockClear();

      emit('shotReceived', {});

      expect(audio.start).toHaveBeenCalledTimes(1);
    });

    it.each(['DISAG_KT_RDT_ZIE_1_RIFLE', 'DISAG_KT_RDT_ZIE_1_PISTOL'])(
      'plays shot sound for a validated DISAG RedDot hit from %s',
      async (deviceId) => {
        useConnectionStore.setState({ deviceId: deviceId });

        renderHook(() => useEventSubscriptions());
        await audio.flushAudioLoad();

        audio.start.mockClear();

        emit('shotReceived', {});

        expect(audio.start).toHaveBeenCalledTimes(1);
      },
    );

    it('does not play shot sound for unsupported devices', async () => {
      useConnectionStore.setState({ deviceId: 'HS10' });

      renderHook(() => useEventSubscriptions());
      await audio.flushAudioLoad();

      audio.start.mockClear();

      emit('shotReceived', {});

      expect(audio.start).not.toHaveBeenCalled();
    });
  });
});
