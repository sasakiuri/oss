// SPDX-License-Identifier: Apache-2.0
/** Selects the serial port and target profile and controls their connection. */

import React from 'react';

import { ErrorAlert } from '@/renderer/presentation/components/common/ErrorAlert';
import type { SelectOption } from '@/renderer/presentation/components/common/Select';
import { DeviceSelector } from '@/renderer/presentation/components/DeviceSelector';
import { PortSelector } from '@/renderer/presentation/components/PortSelector';
import {
  CONNECTABLE_MANUFACTURERS,
  TARGET_MANUFACTURER_LABELS,
  requiresInventoryReview,
} from '@/shared/target/targetDevices';

import { SoftwareInventoryReview } from './SoftwareInventoryReview';
import { useSettingsConnectionTab } from './useSettingsConnectionTab';

/** The manufacturers that offer a serial connection. */
const MANUFACTURER_OPTIONS: SelectOption[] = CONNECTABLE_MANUFACTURERS.map((value) => ({
  value,
  label: TARGET_MANUFACTURER_LABELS[value],
}));

export const SettingsConnectionTab: React.FC = () => {
  const {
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
  } = useSettingsConnectionTab();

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
      {unsupportedProfile && requiresInventoryReview(unsupportedProfile) && (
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
