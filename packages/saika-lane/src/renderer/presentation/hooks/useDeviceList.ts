// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from 'react';

import { connectionService } from '@/renderer/services/connectionService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { TargetDeviceDto, TargetManufacturer } from '@/shared/ipc/contracts';

/**
 * useDeviceList
 *
 * Sub-hook responsible for fetching and managing the device list for a given manufacturer.
 * Automatically re-fetches when the manufacturer changes. The running session keeps its discipline; main rejects a
 * connection to a device that does not support it.
 */
export function useDeviceList(manufacturer: TargetManufacturer) {
  const [deviceOptions, setDeviceOptions] = useState<TargetDeviceDto[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [isLoadingDevices, setIsLoadingDevices] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const isInitialLoadRef = useRef(true);

  const fetchDevices = useCallback(async (mfr: TargetManufacturer, signal?: AbortSignal, preserveSelection = false) => {
    setIsLoadingDevices(true);
    setDeviceError(null);
    setDeviceOptions([]);

    if (!preserveSelection) {
      setSelectedDeviceId('');
    }

    try {
      const { devices } = await connectionService.getDevicesByManufacturer({
        manufacturer: mfr,
      });
      if (signal?.aborted) return;

      setDeviceOptions(devices);
      setSelectedDeviceId((current) => (devices.some((device) => device.id === current) ? current : ''));

      if (devices.length === 1 && devices[0]) {
        setSelectedDeviceId(devices[0].id);
      }
    } catch (err) {
      if (signal?.aborted) return;
      setDeviceError(errorMessage(err, 'Failed to fetch device list'));
      setDeviceOptions([]);
    } finally {
      if (signal?.aborted) return;
      setIsLoadingDevices(false);
    }
  }, []);

  // Auto re-fetch when manufacturer changes (skip initial load)
  useEffect(() => {
    if (isInitialLoadRef.current) {
      isInitialLoadRef.current = false;
      return;
    }

    const controller = new AbortController();
    fetchDevices(manufacturer, controller.signal, false);
    return () => controller.abort();
  }, [manufacturer, fetchDevices]);

  /** Selects the device chosen by the user. */
  const selectDevice = useCallback((deviceId: string) => {
    setSelectedDeviceId(deviceId);
  }, []);

  return {
    deviceOptions,
    selectedDeviceId,
    setSelectedDeviceId,
    selectDevice,
    isLoadingDevices,
    deviceError,
    fetchDevices,
  };
}
