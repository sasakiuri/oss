// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';

import { useConnection } from '@/renderer/presentation/hooks/useConnection';
import { useDeviceList } from '@/renderer/presentation/hooks/useDeviceList';
import { usePortList } from '@/renderer/presentation/hooks/usePortList';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { settingsService } from '@/renderer/services/settingsService';
import type { AppSettingsDto, ConnectionSettingsDto, TargetManufacturer } from '@/shared/ipc/contracts';
import { resolveSavedConnectionPort } from '@/shared/settings/resolveSavedConnectionPort';
import { findTargetDeviceDefinition, isConnectableProfile } from '@/shared/target/targetDevices';

/**
 * The port and target profile choice of the Connection tab: restores the saved connection after the device list
 * has loaded, connects and saves the connection settings and the session's discipline after a successful
 * connection, and disconnects.
 */
export function useSettingsConnectionTab() {
  const { status, connect, disconnect, isConnecting, isDisconnecting, error, clearError } = useConnection();

  const isConnected = status === 'connected';

  const [chosenPort, setChosenPort] = useState<string | null>(null);
  const [selectedManufacturer, setSelectedManufacturer] = useState<TargetManufacturer>('KOHTO');
  const [savedConnectionSettings, setSavedConnectionSettings] = useState<ConnectionSettingsDto | null>(null);
  const [unsupportedProfile, setUnsupportedProfile] = useState<AppSettingsDto['connection'] | null>(null);
  const profileSelectionChanged = useRef(false);

  const { ports, portOptions, isLoadingPorts, portError, refreshPorts } = usePortList();

  const { deviceOptions, selectedDevice, selectDevice, isLoadingDevices, deviceError } =
    useDeviceList(selectedManufacturer);

  const restoredPort =
    savedConnectionSettings && !isLoadingPorts && !portError
      ? resolveSavedConnectionPort(savedConnectionSettings, ports)
      : null;
  // An explicit empty selection prevents an unplugged port from falling back to the saved device.
  if (!isLoadingPorts && chosenPort && !ports.some((port) => port.path === chosenPort)) {
    setChosenPort('');
  }
  const selectedPort = chosenPort ?? restoredPort?.portName ?? '';

  // Restore once the first list settles. A manual profile choice takes precedence.
  useEffect(() => {
    if (isLoadingDevices || savedConnectionSettings || profileSelectionChanged.current) return;
    let cancelled = false;
    void (async () => {
      try {
        const { connection: settings } = await settingsService.getAppSettings();
        if (cancelled || profileSelectionChanged.current) return;
        if (!isConnectableProfile(settings)) {
          setUnsupportedProfile(settings);
          return;
        }
        const device = findTargetDeviceDefinition(settings.deviceId);
        if (!settings.portName) return;

        if (device) selectDevice(device.id);
        setSavedConnectionSettings(settings);
        setSelectedManufacturer(settings.manufacturer);
      } catch {
        // Settings restore failure is non-critical
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isLoadingDevices, savedConnectionSettings, selectDevice]);

  const handlePortChange = useCallback(
    (value: string) => {
      setChosenPort(value);
      clearError();
    },
    [clearError],
  );

  const handleManufacturerChange = useCallback(
    (value: string) => {
      profileSelectionChanged.current = true;
      setUnsupportedProfile(null);
      if (value !== selectedManufacturer) selectDevice('');
      setSelectedManufacturer(value as TargetManufacturer);
      clearError();
    },
    [clearError, selectedManufacturer, selectDevice],
  );

  const handleDeviceChange = useCallback(
    (value: string) => {
      profileSelectionChanged.current = true;
      selectDevice(value);
      clearError();
    },
    [selectDevice, clearError],
  );

  const canConnect = !isLoadingPorts && !portError && !unsupportedProfile && !!selectedPort && !!selectedDevice;
  const handleConnect = useCallback(async () => {
    if (!canConnect) return;

    const selectedPortInfo = ports.find((port) => port.path === selectedPort);
    const baudRate = selectedDevice.baudRate;

    // Keep the saved settings when the connection fails.
    if (!(await connect(selectedPort, selectedManufacturer, selectedDevice.id, baudRate))) return;

    // Save connection settings
    try {
      await settingsService.saveConnectionSettings({
        settings: {
          portName: selectedPort,
          manufacturer: selectedManufacturer,
          deviceId: selectedDevice.id,
          serialNumber: selectedPortInfo?.serialNumber,
          vendorId: selectedPortInfo?.vendorId,
          productId: selectedPortInfo?.productId,
        },
      });
    } catch {
      // Settings save failure is non-critical
    }

    // Save discipline to userPreferences
    const { discipline } = useSessionStore.getState();
    if (discipline) {
      try {
        await settingsService.saveUserPreferences({ preferences: { discipline } });
      } catch {
        // Save failure is non-critical
      }
    }
  }, [canConnect, selectedPort, selectedManufacturer, selectedDevice, ports, connect]);

  const handleDisconnect = useCallback(async () => {
    await disconnect();
  }, [disconnect]);

  const isConnectDisabled = isConnecting || !canConnect;

  return {
    isConnected,
    isConnecting,
    isDisconnecting,
    error,
    selectedPort,
    portOptions,
    isLoadingPorts,
    portError,
    refreshPorts,
    selectedManufacturer,
    selectedDeviceId: selectedDevice?.id ?? '',
    deviceOptions,
    isLoadingDevices,
    deviceError,
    unsupportedProfile,
    isConnectDisabled,
    handlePortChange,
    handleManufacturerChange,
    handleDeviceChange,
    handleConnect,
    handleDisconnect,
  };
}
