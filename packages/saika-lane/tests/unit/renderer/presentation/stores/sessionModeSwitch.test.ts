// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { switchSessionMode } from '@/renderer/presentation/stores/sessionModeSwitch';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { ServiceError } from '@/renderer/services/createServiceMethod';
import { sessionService } from '@/renderer/services/sessionService';

import { rendererShot } from '../../../../helpers/rendererShot';

vi.mock('@/renderer/services/sessionService', () => ({
  sessionService: {
    switchMode: vi.fn(),
  },
}));

const mockSwitchMode = vi.mocked(sessionService.switchMode);

describe('switchSessionMode', () => {
  beforeEach(() => {
    useSessionStore.getState().resetSession();
    vi.clearAllMocks();
  });

  it.each(['SIGHTING', 'MATCH'] as const)('starts an empty %s series without discarding history', async (mode) => {
    const shotInput = { score: 100, timestamp: '2026-10-29T00:00:00Z' };
    const shot = rendererShot({ ...shotInput, mode: 'SIGHTING' });
    useSessionStore.setState({ currentSessionId: 'session-1' });
    useSessionStore.getState().addShot(shot);
    mockSwitchMode.mockImplementationOnce(async () => {
      useSessionStore.getState().addShot(rendererShot({ ...shotInput, shotNumber: 2, mode }));
    });
    await switchSessionMode(mode);
    expect(useSessionStore.getState().currentSeriesStartIndex).toBe(1);
    expect(useSessionStore.getState().shots).toHaveLength(2);
    expect(useSessionStore.getState().shots[1]).toMatchObject({ mode, isRecorded: mode === 'MATCH' });
    expect(useSessionStore.getState().mode).toBe(mode);
  });

  it('keeps the current series boundary when switching fails', async () => {
    useSessionStore.setState({ currentSessionId: 'session-1' });
    useSessionStore.getState().setCurrentSeriesStartIndex(2);
    mockSwitchMode.mockRejectedValueOnce(new Error('Failed'));
    await expect(switchSessionMode('MATCH')).rejects.toThrow('Failed');
    expect(useSessionStore.getState().currentSeriesStartIndex).toBe(2);
  });

  describe('with a started session', () => {
    beforeEach(() => {
      useSessionStore.setState({ currentSessionId: 'session-123' });
      useSessionStore.setState({ discipline: 'AIR_RIFLE_10M' });
    });

    it('succeeds in switching mode', async () => {
      mockSwitchMode.mockResolvedValue(undefined);

      await switchSessionMode('MATCH');

      expect(mockSwitchMode).toHaveBeenCalledWith({
        sessionId: 'session-123',
        mode: 'MATCH',
      });
      expect(useSessionStore.getState().mode).toBe('MATCH');
    });

    it('throws an error when session has not been started', async () => {
      useSessionStore.getState().resetSession();

      await expect(switchSessionMode('MATCH')).rejects.toThrow('Session has not been started');
      expect(mockSwitchMode).not.toHaveBeenCalled();
    });

    it('rejects with the service error and leaves the mode', async () => {
      mockSwitchMode.mockRejectedValue(new ServiceError('Failed to switch mode', 'SWITCH_MODE_FAILED'));

      await expect(switchSessionMode('MATCH')).rejects.toThrow('Failed to switch mode');
      expect(useSessionStore.getState().mode).toBe('SIGHTING');
    });

    it('can switch again after a failure', async () => {
      mockSwitchMode.mockRejectedValueOnce(new Error('Temporary error')).mockResolvedValueOnce(undefined);

      await expect(switchSessionMode('MATCH')).rejects.toThrow('Temporary error');
      await switchSessionMode('MATCH');

      expect(useSessionStore.getState().mode).toBe('MATCH');
    });
  });
});
