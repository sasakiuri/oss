// SPDX-License-Identifier: MIT
/** Selects the serial port and target profile and controls their connection. */

import React, { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorAlert } from '@/renderer/presentation/components/common/ErrorAlert';
import type { SelectOption } from '@/renderer/presentation/components/common/Select';
import { DeviceSelector } from '@/renderer/presentation/components/DeviceSelector';
import { PortSelector } from '@/renderer/presentation/components/PortSelector';
import { useConnection } from '@/renderer/presentation/hooks/useConnection';
import { useDeviceList } from '@/renderer/presentation/hooks/useDeviceList';
import { usePortList } from '@/renderer/presentation/hooks/usePortList';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { settingsService } from '@/renderer/services/settingsService';
import type { AppSettingsDto, ConnectionSettingsDto, TargetManufacturer } from '@/shared/ipc/contracts';
import { resolveSavedConnectionPort } from '@/shared/settings/resolveSavedConnectionPort';
import { findTargetDeviceDefinition } from '@/shared/target/targetDevices';

import { SoftwareInventoryReview } from './SoftwareInventoryReview';

/**
 * Manufacturer options
 */
const MANUFACTURER_OPTIONS: SelectOption[] = [
  { value: 'KOHTO', label: 'Kohto Electronics' },
  { value: 'DISAG', label: 'DISAG RedDot' },
];

export const SettingsConnectionTab: React.FC = () => {
  const { status, connect, disconnect, isConnecting, isDisconnecting, error, clearError } = useConnection();

  const isConnected = status === 'connected';

  const [selectedPort, setSelectedPort] = useState('');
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
  const hasUserSelectedPortRef = useRef(false);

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
        const savedId = settings.deviceId;
        const device = findTargetDeviceDefinition(savedId ?? undefined);
        if (
          !MANUFACTURER_OPTIONS.some(({ value }) => value === settings.manufacturer) ||
          (savedId && (!device?.adapter || device.manufacturer !== settings.manufacturer))
        ) {
          setUnsupportedProfile(settings);
          return;
        }
        if (!settings.portName) return;

        setPendingSavedDeviceId(device?.id ?? null);
        setSavedConnectionSettings(settings);
        if (settings.portName) {
          setSelectedPort(settings.portName);
        }
        setSelectedManufacturer(settings.manufacturer);
      } catch {
        // Settings restore failure is non-critical
      }
    })();

    return () => controller.abort();
  }, [fetchDevices, setSelectedPort, setSelectedManufacturer]);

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

  useEffect(() => {
    if (hasUserSelectedPortRef.current || isLoadingPorts || !savedConnectionSettings?.portName) {
      return;
    }

    const resolvedPort = resolveSavedConnectionPort(savedConnectionSettings, ports);
    const nextPort = resolvedPort?.portName ?? savedConnectionSettings.portName;
    setSelectedPort((currentPort) => (currentPort === nextPort ? currentPort : nextPort));
  }, [isLoadingPorts, ports, savedConnectionSettings]);

  const handlePortChange = useCallback(
    (value: string) => {
      hasUserSelectedPortRef.current = true;
      setSelectedPort(value);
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
        portName: selectedPort,
        manufacturer: selectedManufacturer,
        deviceId: selectedDevice.id,
        serialNumber: selectedPortInfo?.serialNumber,
        vendorId: selectedPortInfo?.vendorId,
        productId: selectedPortInfo?.productId,
      });
    } catch {
      // Settings save failure is non-critical
    }

    // Save discipline to userPreferences
    const { discipline } = useSessionStore.getState();
    if (discipline) {
      try {
        await settingsService.saveUserPreferences({ discipline });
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

  const isRestoredSavedPort = selectedPort !== '' && savedConnectionSettings?.portName === selectedPort;
  const isSelectedPortAvailable =
    selectedPort !== '' &&
    (hasUserSelectedPortRef.current ||
      isLoadingPorts ||
      portError !== null ||
      isRestoredSavedPort ||
      ports.some((port) => port.path === selectedPort));
  const isConnectDisabled =
    !!unsupportedProfile ||
    !isSelectedPortAvailable ||
    isConnecting ||
    isLoadingDevices ||
    !!deviceError ||
    !selectedDevice;

  return (
    <div className="flex flex-col gap-4 p-4">
      <PortSelector
        selectedPort={selectedPort}
        portOptions={portOptions}
        isLoadingPorts={isLoadingPorts}
        portError={portError}
        onPortChange={handlePortChange}
        onRefresh={refreshPorts}
      />

      <DeviceSelector
        selectedManufacturer={unsupportedProfile ? '' : selectedManufacturer}
        selectedDeviceId={unsupportedProfile ? '' : selectedDeviceId}
        manufacturerOptions={MANUFACTURER_OPTIONS}
        deviceOptions={unsupportedProfile ? [] : deviceOptions}
        isLoadingDevices={isLoadingDevices}
        deviceError={deviceError}
        onManufacturerChange={handleManufacturerChange}
        onDeviceChange={handleDeviceChange}
      />

      {unsupportedProfile && (
        <ErrorAlert>
          The saved profile {[unsupportedProfile.manufacturer, unsupportedProfile.deviceId].filter(Boolean).join(' / ')}{' '}
          has no supported connection in this version of Lane.
        </ErrorAlert>
      )}
      {unsupportedProfile?.manufacturer === 'SIUS' && unsupportedProfile.deviceId && (
        <SoftwareInventoryReview key={JSON.stringify(unsupportedProfile)} profile={unsupportedProfile} />
      )}
      {error && <ErrorAlert>{error}</ErrorAlert>}

      <div className="mt-2 flex justify-end gap-3">
        {isConnected ? (
          <button
            type="button"
            onClick={handleDisconnect}
            disabled={isDisconnecting}
            className="rounded bg-red-600 px-6 py-2 text-sm font-medium text-white transition-colors hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isDisconnecting ? 'Disconnecting...' : 'Disconnect'}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleConnect}
            disabled={isConnectDisabled}
            className="rounded bg-blue-600 px-6 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isConnecting ? 'Connecting...' : 'Connect'}
          </button>
        )}
      </div>
    </div>
  );
};
