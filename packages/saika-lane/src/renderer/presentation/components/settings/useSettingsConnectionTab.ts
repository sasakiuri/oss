// SPDX-License-Identifier: MIT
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

  const { deviceOptions, selectedDeviceId, selectDevice, isLoadingDevices, deviceError } =
    useDeviceList(selectedManufacturer);

  const selectedDevice = deviceOptions.find(
    (device) =>
      device.manufacturer === selectedManufacturer &&
      (device.id === selectedDeviceId || (!selectedDeviceId && deviceOptions.length === 1)),
  );

  const restoredPort =
    savedConnectionSettings && !isLoadingPorts && !portError
      ? resolveSavedConnectionPort(savedConnectionSettings, ports)
      : null;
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

  const handleConnect = useCallback(async () => {
    if (unsupportedProfile || !selectedPort || !selectedDevice || isLoadingDevices || deviceError) return;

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
  }, [
    unsupportedProfile,
    selectedPort,
    selectedManufacturer,
    selectedDevice,
    isLoadingDevices,
    deviceError,
    ports,
    connect,
  ]);

  const handleDisconnect = useCallback(async () => {
    await disconnect();
  }, [disconnect]);

  const isConnectDisabled =
    !!unsupportedProfile || !selectedPort || isConnecting || isLoadingDevices || !!deviceError || !selectedDevice;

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
    selectedDeviceId,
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
