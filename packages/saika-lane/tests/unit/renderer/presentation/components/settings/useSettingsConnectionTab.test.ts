// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';

import { useSettingsConnectionTab } from '@/renderer/presentation/components/settings/useSettingsConnectionTab';
import type { TargetDeviceDto } from '@/shared/ipc/contracts';

import { installMockElectronAPI } from '../../../../../helpers/mockElectronAPI';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const kohto: TargetDeviceDto = {
  id: 'MT201',
  manufacturer: 'KOHTO',
  displayName: 'MT201',
  baudRate: 9600,
  supportedDisciplines: ['BEAM_RIFLE_10M'],
};
const pistol: TargetDeviceDto = {
  ...kohto,
  id: 'BPT216',
  displayName: 'BPT-216',
  supportedDisciplines: ['BEAM_PISTOL_10M'],
};
const redDot: TargetDeviceDto = {
  ...kohto,
  id: 'DISAG_KT_RDT_ZIE_1_RIFLE',
  manufacturer: 'DISAG',
  displayName: 'RedDot',
};
const listed = (...devices: TargetDeviceDto[]) => ({ success: true as const, data: { devices } });
let api: ReturnType<typeof installMockElectronAPI>;
beforeEach(() => {
  api = installMockElectronAPI();
  api.usb.listPorts.mockResolvedValue({
    success: true,
    data: { ports: [{ path: 'COM3', serialNumber: 'saved' }, { path: 'COM4' }] },
  });
});

async function saved(device: TargetDeviceDto, id = device.id) {
  const settings = await api.settings.getAppSettings();
  if (!settings.success) throw new Error('Expected initial settings');
  return {
    success: true as const,
    data: {
      ...settings.data,
      connection: {
        ...settings.data.connection,
        portName: 'COM5',
        serialNumber: 'saved',
        manufacturer: device.manufacturer,
        deviceId: id,
      },
    },
  };
}

it('restores a saved alias and leaves a manual port selection in place', async () => {
  const settings = await saved(pistol, 'BP216');
  const pending = deferred<typeof settings>();
  api.settings.getAppSettings.mockClear().mockReturnValue(pending.promise);
  api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
  const { result } = renderHook(() => useSettingsConnectionTab());
  await waitFor(() => expect(api.settings.getAppSettings).toHaveBeenCalledTimes(1));
  expect(result.current.selectedDeviceId).toBe('');
  act(() => result.current.handlePortChange('COM4'));
  await act(async () => pending.resolve(settings));
  expect(result.current.selectedDeviceId).toBe('BPT216');
  expect(result.current.selectedPort).toBe('COM4');
  expect(result.current.isConnectDisabled).toBe(false);
});

it.each(['empty', 'failure'])('restores a different manufacturer after an %s initial list', async (outcome) => {
  api.settings.getAppSettings.mockResolvedValue(await saved(redDot));
  const list = api.usb.getDevicesByManufacturer;
  if (outcome === 'empty') list.mockResolvedValueOnce(listed());
  else list.mockRejectedValueOnce(new Error('unavailable'));
  list.mockResolvedValue(listed(redDot));
  const { result } = renderHook(() => useSettingsConnectionTab());
  await waitFor(() => expect(result.current.selectedDeviceId).toBe(redDot.id));
  expect(result.current.deviceError).toBeNull();
  expect(result.current.selectedPort).toBe('COM3');
  expect(result.current.isConnectDisabled).toBe(false);
  expect(list.mock.calls).toEqual([[{ manufacturer: 'KOHTO' }], [{ manufacturer: 'DISAG' }]]);
});

it('keeps a manual profile when the saved connection arrives later', async () => {
  const settings = await saved(redDot);
  const pending = deferred<typeof settings>();
  api.settings.getAppSettings.mockClear().mockReturnValue(pending.promise);
  api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto, pistol));
  const { result } = renderHook(() => useSettingsConnectionTab());
  await waitFor(() => expect(api.settings.getAppSettings).toHaveBeenCalledTimes(1));
  act(() => result.current.handleDeviceChange(kohto.id));
  await act(async () => pending.resolve(settings));
  expect(result.current.selectedManufacturer).toBe('KOHTO');
  expect(result.current.selectedDeviceId).toBe(kohto.id);
});

it('keeps an unsupported saved profile disconnected even with one available device', async () => {
  api.settings.getAppSettings.mockResolvedValue(await saved(kohto, 'unknown'));
  api.usb.getDevicesByManufacturer.mockResolvedValue(listed(kohto));
  const { result } = renderHook(() => useSettingsConnectionTab());
  await waitFor(() => expect(result.current.unsupportedProfile?.deviceId).toBe('unknown'));
  act(() => result.current.handlePortChange('COM4'));
  expect(result.current.isConnectDisabled).toBe(true);
});

it.each(['success', 'failure'])('ignores a late initial %s after switching manufacturers', async (outcome) => {
  const first = deferred<ReturnType<typeof listed>>();
  api.usb.getDevicesByManufacturer.mockReturnValueOnce(first.promise).mockResolvedValue(listed(redDot));
  const { result } = renderHook(() => useSettingsConnectionTab());
  act(() => result.current.handleManufacturerChange('DISAG'));
  await waitFor(() => expect(result.current.selectedDeviceId).toBe(redDot.id));
  await act(async () => {
    if (outcome === 'success') first.resolve(listed(kohto));
    else first.reject(new Error('outdated'));
  });
  expect(result.current.selectedManufacturer).toBe('DISAG');
  expect(result.current.deviceOptions).toEqual([redDot]);
  expect(result.current.selectedDeviceId).toBe(redDot.id);
  expect(result.current.deviceError).toBeNull();
  expect(result.current.isLoadingDevices).toBe(false);
});
