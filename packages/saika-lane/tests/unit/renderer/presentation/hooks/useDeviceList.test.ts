// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDeviceList } from '@/renderer/presentation/hooks/useDeviceList';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { connectionService } from '@/renderer/services/connectionService';
import type { TargetDeviceDto, TargetManufacturer } from '@/shared/ipc/contracts';

vi.mock('@/renderer/services/connectionService', () => ({ connectionService: { getDevicesByManufacturer: vi.fn() } }));
const custom: TargetDeviceDto = {
  id: 'CUSTOM',
  manufacturer: 'CUSTOM',
  displayName: 'Custom',
  baudRate: 9600,
  supportedDisciplines: ['AIR_RIFLE_10M', 'RIFLE_300M', 'PISTOL_50M'],
};

describe('useDeviceList', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useSessionStore.getState().resetSession();
  });

  it.each(['RIFLE_300M', 'PISTOL_50M'] as const)(
    'preserves %s when automatically selecting the only available device',
    async (discipline) => {
      useSessionStore.getState().setDiscipline(discipline);
      vi.mocked(connectionService.getDevicesByManufacturer).mockResolvedValue({ devices: [custom] });
      const { result } = renderHook(() => useDeviceList('CUSTOM'));
      await waitFor(() => expect(result.current.isLoadingDevices).toBe(false));
      expect(result.current.selectedDevice?.id).toBe('CUSTOM');
      expect(useSessionStore.getState().discipline).toBe(discipline);
    },
  );

  it("keeps the running session's discipline when the only listed device does not support it", async () => {
    useSessionStore.setState({ currentSessionId: 'session-1', discipline: 'RIFLE_300M' });
    vi.mocked(connectionService.getDevicesByManufacturer).mockResolvedValue({
      devices: [
        {
          id: 'MT201',
          manufacturer: 'KOHTO',
          displayName: 'MT201',
          baudRate: 9600,
          supportedDisciplines: ['BEAM_RIFLE_10M'],
        },
      ],
    });
    const { result } = renderHook(() => useDeviceList('KOHTO'));
    await waitFor(() => expect(result.current.isLoadingDevices).toBe(false));
    expect(result.current.selectedDevice?.id).toBe('MT201');
    expect(useSessionStore.getState().discipline).toBe('RIFLE_300M');
  });

  it('clears a saved device selection when its connection is no longer available', async () => {
    vi.mocked(connectionService.getDevicesByManufacturer)
      .mockResolvedValueOnce({ devices: [custom] })
      .mockResolvedValue({ devices: [] });
    const { result, rerender } = renderHook((manufacturer: TargetManufacturer) => useDeviceList(manufacturer), {
      initialProps: 'CUSTOM' as TargetManufacturer,
    });
    await waitFor(() => expect(result.current.selectedDevice?.id).toBe('CUSTOM'));
    act(() => result.current.selectDevice('CUSTOM'));
    rerender('KOHTO');
    await waitFor(() => expect(result.current.isLoadingDevices).toBe(false));
    expect(result.current.selectedDevice).toBeNull();
    expect(result.current.deviceOptions).toEqual([]);
  });

  describe('selectDevice', () => {
    const mt201: TargetDeviceDto = {
      id: 'MT201',
      manufacturer: 'KOHTO',
      displayName: 'MT201',
      baudRate: 9600,
      supportedDisciplines: ['AIR_RIFLE_10M'],
    };
    const unsupported: TargetDeviceDto = { ...mt201, id: 'CUSTOM1', supportedDisciplines: [] };

    async function listed(devices: TargetDeviceDto[], manufacturer: TargetManufacturer = 'KOHTO') {
      vi.mocked(connectionService.getDevicesByManufacturer).mockResolvedValue({ devices });
      const { result } = renderHook(() => useDeviceList(manufacturer));
      await waitFor(() => expect(result.current.isLoadingDevices).toBe(false));
      return result;
    }

    it("selects the device without changing the running session's discipline it does not support", async () => {
      const result = await listed([mt201, unsupported]);
      useSessionStore.setState({ currentSessionId: 'session-1', discipline: 'BEAM_PISTOL_10M' });

      act(() => result.current.selectDevice('MT201'));

      expect(result.current.selectedDevice?.id).toBe('MT201');
      expect(useSessionStore.getState().discipline).toBe('BEAM_PISTOL_10M');
    });

    it.each(['RIFLE_300M', 'PISTOL_50M'] as const)('preserves %s when choosing Custom input', async (discipline) => {
      const result = await listed([custom, { ...custom, id: 'CUSTOM2' }], 'CUSTOM');
      useSessionStore.getState().setDiscipline(discipline);

      act(() => result.current.selectDevice('CUSTOM'));

      expect(result.current.selectedDevice?.id).toBe('CUSTOM');
      expect(useSessionStore.getState().discipline).toBe(discipline);
    });

    it('keeps the discipline for a device without supported disciplines', async () => {
      const result = await listed([mt201, unsupported]);

      act(() => result.current.selectDevice('CUSTOM1'));

      expect(result.current.selectedDevice?.id).toBe('CUSTOM1');
      expect(useSessionStore.getState().discipline).toBeNull();
    });
  });
});
