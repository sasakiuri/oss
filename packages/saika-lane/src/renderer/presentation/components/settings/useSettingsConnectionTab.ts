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
  const [pendingSavedDeviceId, setPendingSavedDeviceId] = useState<string | null>(null);
  const [unsupportedProfile, setUnsupportedProfile] = useState<AppSettingsDto['connection'] | null>(null);
  const profileSelectionChanged = useRef(false);

  const { ports, portOptions, isLoadingPorts, portError, refreshPorts } = usePortList();

  const {
    deviceOptions,
    selectedDeviceId,
    setSelectedDeviceId,
    selectDevice,
    isLoadingDevices,
    deviceError,
    fetchDevices,
  } = useDeviceList(selectedManufacturer);

  const selectedDevice = deviceOptions.find(
    (device) =>
      device.manufacturer === selectedManufacturer &&
      (device.id === selectedDeviceId || (!selectedDeviceId && deviceOptions.length === 1)),
  );

  // Ref to capture current manufacturer for mount-only effect
  const selectedManufacturerRef = useRef(selectedManufacturer);
  selectedManufacturerRef.current = selectedManufacturer;
  const restoredPort =
    savedConnectionSettings && !isLoadingPorts && !portError
      ? resolveSavedConnectionPort(savedConnectionSettings, ports)
      : null;
  const selectedPort = chosenPort ?? restoredPort?.portName ?? '';

  // Mount effect: fetch device list and restore saved connection settings
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    (async () => {
      await fetchDevices(selectedManufacturerRef.current, signal, true);
      if (signal.aborted) return;

      try {
        const { connection: settings } = await settingsService.getAppSettings();
        if (signal.aborted || profileSelectionChanged.current) return;
        if (!isConnectableProfile(settings)) {
          setUnsupportedProfile(settings);
          return;
        }
        const device = findTargetDeviceDefinition(settings.deviceId);
        if (!settings.portName) return;

        setPendingSavedDeviceId(device?.id ?? null);
        setSavedConnectionSettings(settings);
        setSelectedManufacturer(settings.manufacturer);
      } catch {
        // Settings restore failure is non-critical
      }
    })();

    return () => controller.abort();
  }, [fetchDevices, setSelectedManufacturer]);

  useEffect(() => {
    if (pendingSavedDeviceId === null || isLoadingDevices || deviceOptions.length === 0) {
      return;
    }

    const optionsMatchSelectedManufacturer = deviceOptions.every(
      (device) => device.manufacturer === selectedManufacturer,
    );
    if (!optionsMatchSelectedManufacturer) {
      return;
    }

    if (deviceOptions.some((device) => device.id === pendingSavedDeviceId)) {
      setSelectedDeviceId(pendingSavedDeviceId);
    }
    setPendingSavedDeviceId(null);
  }, [deviceOptions, isLoadingDevices, pendingSavedDeviceId, selectedManufacturer, setSelectedDeviceId]);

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
      setPendingSavedDeviceId(null);
      setSelectedManufacturer(value as TargetManufacturer);
      clearError();
    },
    [clearError],
  );

  const handleDeviceChange = useCallback(
    (value: string) => {
      profileSelectionChanged.current = true;
      setPendingSavedDeviceId(null);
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
