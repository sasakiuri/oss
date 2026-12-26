// SPDX-License-Identifier: Apache-2.0
import type { ITargetAdapter } from '@/main/modules/target/adapters/ITargetAdapter';

/** Maps manufacturer and device IDs to adapters registered in target.module.ts. */
export class AdapterRegistry {
  private readonly adapters: Map<string, ITargetAdapter>;

  private readonly deviceAdapters: Map<string, ITargetAdapter>;

  constructor() {
    this.adapters = new Map<string, ITargetAdapter>();
    this.deviceAdapters = new Map<string, ITargetAdapter>();
  }

  registerAdapter(manufacturerId: string, adapter: ITargetAdapter): void {
    this.adapters.set(manufacturerId, adapter);
  }

  removeAdapter(manufacturerId: string): boolean {
    return this.adapters.delete(manufacturerId);
  }

  hasAdapter(manufacturerId: string): boolean {
    return this.adapters.has(manufacturerId);
  }

  getAdapterCount(): number {
    return this.adapters.size;
  }

  getAdapter(manufacturerId: string): ITargetAdapter | undefined {
    return this.adapters.get(manufacturerId);
  }

  /**
   * Registers the adapter of a device ID without changing the manufacturer
   * adapter that reads profiles without a device ID.
   */
  registerDeviceAdapter(deviceId: string, adapter: ITargetAdapter): void {
    this.deviceAdapters.set(deviceId, adapter);
  }

  getAdapterByDeviceId(deviceId: string): ITargetAdapter | undefined {
    return this.deviceAdapters.get(deviceId);
  }

  hasDeviceAdapter(deviceId: string): boolean {
    return this.deviceAdapters.has(deviceId);
  }

  getRegisteredManufacturerIds(): string[] {
    return Array.from(this.adapters.keys());
  }

  getRegisteredDeviceIds(): string[] {
    return Array.from(this.deviceAdapters.keys());
  }
}
