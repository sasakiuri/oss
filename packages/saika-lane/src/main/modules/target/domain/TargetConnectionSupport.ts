// SPDX-License-Identifier: Apache-2.0
import { findTargetDeviceDefinition } from '@/shared/target/targetDevices';

/** The adapter lookups that decide whether a manufacturer or device can be connected. */
export interface TargetAdapterAvailability {
  hasAdapter(manufacturerId: string): boolean;
  hasDeviceAdapter(deviceId: string): boolean;
}

export interface ITargetConnectionSupport {
  unavailableReason(manufacturerId: string, deviceId?: string): string | null;
}

/** Connection availability follows the installed readers, independently of target geometry and competition rules. */
export class TargetConnectionSupport implements ITargetConnectionSupport {
  constructor(private readonly adapters: TargetAdapterAvailability) {}

  unavailableReason(manufacturerId: string, deviceId?: string): string | null {
    if (deviceId !== undefined) {
      const definition = findTargetDeviceDefinition(deviceId);
      if (definition && definition.manufacturer !== manufacturerId)
        return `Device ${deviceId} belongs to ${definition.manufacturer}, not ${manufacturerId}`;
      if (!this.adapters.hasDeviceAdapter(deviceId)) return `No serial connection is available for device ${deviceId}`;
    } else if (!this.adapters.hasAdapter(manufacturerId)) {
      return `No serial connection is available for manufacturer ${manufacturerId}`;
    }
    return null;
  }
}
