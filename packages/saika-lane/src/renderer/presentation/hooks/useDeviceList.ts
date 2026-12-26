// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { connectionService } from '@/renderer/services/connectionService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { TargetDeviceDto, TargetManufacturer } from '@/shared/ipc/contracts';

const NO_DEVICES: TargetDeviceDto[] = [];

/** A saved or manual choice is usable only while main lists it for this manufacturer. */
export function useDeviceList(manufacturer: TargetManufacturer) {
  const [desiredId, selectDevice] = useState('');
  const list = useLoadedValue(async () => {
    const { devices } = await connectionService.getDevicesByManufacturer({ manufacturer });
    return { manufacturer, devices };
  }, [manufacturer]);

  const deviceOptions =
    !list.loading && list.error === null && list.value?.manufacturer === manufacturer ? list.value.devices : NO_DEVICES;
  const candidate =
    deviceOptions.length === 1 ? deviceOptions[0] : deviceOptions.find((device) => device.id === desiredId);
  const selectedDevice = candidate?.manufacturer === manufacturer ? candidate : null;
  return {
    deviceOptions,
    selectedDevice,
    selectDevice,
    isLoadingDevices: list.loading,
    deviceError: list.error !== null ? errorMessage(list.error, 'Failed to fetch device list') : null,
  };
}
