// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it } from 'vitest';

import { useConnectionStore } from '@/renderer/presentation/stores/connectionStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { SessionMode, ShotDto } from '@/shared/ipc/contracts';

import { rendererShot } from '../../../../helpers/rendererShot';

describe('sessionStore', () => {
  beforeEach(() => {
    // Reset the store before each test
    useSessionStore.getState().resetSession();
  });

  describe('initial state', () => {
    it('currentSessionId is null', () => {
      const { currentSessionId } = useSessionStore.getState();
      expect(currentSessionId).toBeNull();
    });

    it('mode is SIGHTING', () => {
      const { mode } = useSessionStore.getState();
      expect(mode).toBe('SIGHTING');
    });

    it('shots is an empty array', () => {
      const { shots } = useSessionStore.getState();
      expect(shots).toEqual([]);
      expect(shots).toHaveLength(0);
    });

    it('preparation shot number reset indices is an empty array', () => {
      const { preparationShotNumberResetIndices } = useSessionStore.getState();
      expect(preparationShotNumberResetIndices).toEqual([]);
    });
  });

  describe('startSession', () => {
    it('can set session ID', () => {
      const { startSession } = useSessionStore.getState();
      const sessionId = 'test-session-123';

      startSession({ sessionId: sessionId, discipline: 'AIR_RIFLE_10M' });

      const { currentSessionId } = useSessionStore.getState();
      expect(currentSessionId).toBe(sessionId);
    });

    it('clears the active id on reset', () => {
      const { startSession } = useSessionStore.getState();

      startSession({ sessionId: 'test-session-123', discipline: 'AIR_RIFLE_10M' });
      useSessionStore.getState().resetSession();

      const { currentSessionId } = useSessionStore.getState();
      expect(currentSessionId).toBeNull();
    });

    it('starts with the initial mode and empty shot list', () => {
      const { startSession, mode, shots } = useSessionStore.getState();

      startSession({ sessionId: 'test-session-123', discipline: 'AIR_RIFLE_10M' });

      const stateAfter = useSessionStore.getState();
      expect(stateAfter.mode).toBe(mode);
      expect(stateAfter.shots).toEqual(shots);
    });
  });

  describe('setMode', () => {
    it('can change mode to MATCH', () => {
      const { setMode } = useSessionStore.getState();

      setMode('MATCH');

      const { mode } = useSessionStore.getState();
      expect(mode).toBe('MATCH');
    });

    it('can change mode to SIGHTING', () => {
      const { setMode } = useSessionStore.getState();

      setMode('MATCH');
      setMode('SIGHTING');

      const { mode } = useSessionStore.getState();
      expect(mode).toBe('SIGHTING');
    });

    it('changing mode does not affect other state', () => {
      const { setMode, currentSessionId, shots } = useSessionStore.getState();

      setMode('MATCH');

      const stateAfter = useSessionStore.getState();
      expect(stateAfter.currentSessionId).toBe(currentSessionId);
      expect(stateAfter.shots).toEqual(shots);
    });
  });

  describe('addShot', () => {
    it('can add a shot', () => {
      const { addShot } = useSessionStore.getState();
      const shot: ShotDto = rendererShot({ x: 1.5, y: 2.0 });

      addShot(shot);

      const { shots } = useSessionStore.getState();
      expect(shots).toHaveLength(1);
      expect(shots[0]).toEqual(shot);
    });

    it('can add multiple shots', () => {
      const { addShot } = useSessionStore.getState();
      const shot1: ShotDto = rendererShot({ x: 1.5, y: 2.0 });
      const shot2: ShotDto = rendererShot({
        shotNumber: 2,
        score: 108,
        x: 0.5,
        y: 1.0,
        timestamp: '2026-01-14T10:01:00Z',
      });

      addShot(shot1);
      addShot(shot2);

      const { shots } = useSessionStore.getState();
      expect(shots).toHaveLength(2);
      expect(shots[0]).toEqual(shot1);
      expect(shots[1]).toEqual(shot2);
    });

    it('keeps equal numbers in arrival order and repositions a corrected shot without duplicating it', () => {
      const { addShot } = useSessionStore.getState();
      const first = rendererShot({ id: 'first', shotNumber: 2 });
      const second = rendererShot({ id: 'second', shotNumber: 2 });
      const late = rendererShot({ id: 'late', shotNumber: 1 });
      addShot(first);
      addShot(second);
      const before = useSessionStore.getState().shots;
      addShot(late);
      expect(useSessionStore.getState().shots).toEqual([late, first, second]);
      const corrected = { ...first, shotNumber: 3, score: 98 };
      addShot(corrected);
      expect(useSessionStore.getState().shots).toEqual([late, second, corrected]);
      addShot({ ...corrected, score: 99 });
      expect(useSessionStore.getState().shots).toEqual([late, second, { ...corrected, score: 99 }]);
      expect(before).toEqual([first, second]);
    });

    it('does not mutate existing shots array when adding (immutability)', () => {
      const { addShot, shots: initialShots } = useSessionStore.getState();
      const shot: ShotDto = rendererShot({ x: 1.5, y: 2.0 });

      addShot(shot);

      const { shots: newShots } = useSessionStore.getState();
      expect(newShots).not.toBe(initialShots);
      expect(initialShots).toHaveLength(0);
      expect(newShots).toHaveLength(1);
    });
  });

  describe('markPreparationShotNumberReset', () => {
    it('records the current shot index', () => {
      const { addShot, markPreparationShotNumberReset } = useSessionStore.getState();

      addShot(rendererShot({ mode: 'SIGHTING', x: 1.5, y: 2.0 }));
      markPreparationShotNumberReset();

      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([1]);
    });

    it('does not add duplicate reset indices without intervening shots', () => {
      const { markPreparationShotNumberReset } = useSessionStore.getState();

      markPreparationShotNumberReset();
      markPreparationShotNumberReset();

      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([0]);
    });
  });

  describe('clearSessionData', () => {
    it('clears shots while preserving the active session context', () => {
      const { startSession, setMode, addShot, clearSessionData } = useSessionStore.getState();
      startSession({ sessionId: 'test-session-123', discipline: 'AIR_RIFLE_10M' });
      setMode('MATCH');
      addShot(rendererShot({ x: 1.5, y: 2.0 }));
      useSessionStore.getState().setCurrentSeriesStartIndex(1);

      clearSessionData();

      const state = useSessionStore.getState();
      expect(state.currentSessionId).toBe('test-session-123');
      expect(state.mode).toBe('MATCH');
      expect(state.discipline).toBe('AIR_RIFLE_10M');
      expect(state.currentSeriesStartIndex).toBe(0);
      expect(state.shots).toEqual([]);
    });
  });

  describe('resetSession', () => {
    it('can reset session state to initial state', () => {
      const { startSession, setMode, addShot, resetSession } = useSessionStore.getState();

      // Change state
      startSession({ sessionId: 'test-session-123', discipline: 'AIR_RIFLE_10M' });
      setMode('MATCH');
      addShot(rendererShot({ x: 1.5, y: 2.0 }));

      useSessionStore.getState().setCurrentSeriesStartIndex(1);
      // Execute reset
      resetSession();

      // Verify reset to initial state
      const state = useSessionStore.getState();
      expect(state.currentSessionId).toBeNull();
      expect(state.mode).toBe('SIGHTING');
      expect(state.shots).toEqual([]);
      expect(state.preparationShotNumberResetIndices).toEqual([]);
      expect(state.currentSeriesStartIndex).toBe(0);
    });

    it('leaves the connected device in the connection store on reset', () => {
      const { startSession, setMode, addShot, resetSession } = useSessionStore.getState();

      // Set device info and session state
      useConnectionStore.getState().setConnection('conn-1', 'MT201');
      startSession({ sessionId: 'test-session-123', discipline: 'AIR_RIFLE_10M' });
      setMode('MATCH');
      addShot(rendererShot({ x: 1.5, y: 2.0 }));

      // Execute reset
      resetSession();

      // Session state is reset but device info is preserved
      const state = useSessionStore.getState();
      expect(state.currentSessionId).toBeNull();
      expect(state.mode).toBe('SIGHTING');
      expect(state.shots).toEqual([]);
      expect(useConnectionStore.getState().deviceId).toBe('MT201');
    });

    it('can reset multiple times without issues', () => {
      const { resetSession } = useSessionStore.getState();

      resetSession();
      resetSession();
      resetSession();

      const state = useSessionStore.getState();
      expect(state.currentSessionId).toBeNull();
      expect(state.mode).toBe('SIGHTING');
      expect(state.shots).toEqual([]);
    });
  });

  describe('integration scenarios', () => {
    it('session start -> add shots -> reset flow works correctly', () => {
      const { startSession, setMode, addShot, resetSession } = useSessionStore.getState();

      // Start session
      startSession({ sessionId: 'session-123', discipline: 'AIR_RIFLE_10M' });
      setMode('MATCH');

      // Add shots
      const shot1: ShotDto = rendererShot({ x: 1.5, y: 2.0 });
      const shot2: ShotDto = rendererShot({
        shotNumber: 2,
        score: 108,
        x: 0.5,
        y: 1.0,
        timestamp: '2026-01-14T10:01:00Z',
      });
      addShot(shot1);
      addShot(shot2);

      // Verify state
      let state = useSessionStore.getState();
      expect(state.currentSessionId).toBe('session-123');
      expect(state.mode).toBe('MATCH');
      expect(state.shots).toHaveLength(2);

      // Reset
      resetSession();

      // Verify initial state
      state = useSessionStore.getState();
      expect(state.currentSessionId).toBeNull();
      expect(state.mode).toBe('SIGHTING');
      expect(state.shots).toEqual([]);
    });

    it('scenario of switching from sighting mode to match mode', () => {
      const { startSession, setMode, addShot } = useSessionStore.getState();

      // Start session (sighting mode)
      startSession({ sessionId: 'session-456', discipline: 'AIR_RIFLE_10M' });
      setMode('SIGHTING');

      // Add sighting shot
      const sightingShot: ShotDto = rendererShot({ id: 'shot-sighting', mode: 'SIGHTING', score: 102, x: 2.0, y: 1.5 });
      addShot(sightingShot);

      // Switch to match mode
      setMode('MATCH');

      // Add match shot
      const matchShot: ShotDto = rendererShot({
        id: 'shot-match',
        score: 107,
        x: 1.0,
        y: 0.5,
        timestamp: '2026-01-14T10:05:00Z',
      });
      addShot(matchShot);

      // Verify state
      const state = useSessionStore.getState();
      expect(state.currentSessionId).toBe('session-456');
      expect(state.mode).toBe('MATCH');
      expect(state.shots).toHaveLength(2);
    });
  });

  describe('type safety', () => {
    it('SessionMode only accepts "SIGHTING" or "MATCH"', () => {
      const { setMode } = useSessionStore.getState();

      // Checked at TypeScript compile time,
      // this is a type definition verification, not a runtime test
      const validModes: SessionMode[] = ['SIGHTING', 'MATCH'];

      validModes.forEach((mode) => {
        setMode(mode);
        const { mode: currentMode } = useSessionStore.getState();
        expect(currentMode).toBe(mode);
      });
    });

    it('ShotDto has all required properties', () => {
      const { addShot } = useSessionStore.getState();

      const validShot: ShotDto = rendererShot({ x: 1.5, y: 2.0 });

      // Type-checked at TypeScript compile time
      addShot(validShot);

      const { shots } = useSessionStore.getState();
      expect(shots[0]).toHaveProperty('id');
      expect(shots[0]).toHaveProperty('shotNumber');
      expect(shots[0]).toHaveProperty('x');
      expect(shots[0]).toHaveProperty('y');
      expect(shots[0]).toHaveProperty('score');
      expect(shots[0]).toHaveProperty('timestamp');
      expect(shots[0]).toHaveProperty('mode');
      expect(shots[0]).toHaveProperty('isRecorded');
    });
  });
});
