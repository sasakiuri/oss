// SPDX-License-Identifier: Apache-2.0
import type { AdapterContext, DecodedShot } from '@/main/modules/target/domain/AdapterContext';
import type { ITargetDataConverter } from '@/main/modules/target/domain/ITargetDataConverter';
import type { RawData } from '@/main/modules/target/domain/RawData';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import { AdapterRegistry } from './AdapterRegistry';

/** Selects a device or manufacturer adapter and decodes a received record with it. */
export class DataConversionService implements ITargetDataConverter {
  private readonly registry: AdapterRegistry;

  constructor(registry: AdapterRegistry) {
    this.registry = registry;
  }

  /**
   * Decodes RawData with the adapter of its manufacturer.
   *
   * @throws DATA_CONVERSION_ERROR - If no corresponding adapter exists
   */
  convert(rawData: RawData, context: AdapterContext): DecodedShot {
    const manufacturerValue = rawData.manufacturer.value;
    const adapter = this.registry.getAdapter(manufacturerValue);

    if (!adapter) {
      throw ErrorCatalog.createError('DATA_CONVERSION_ERROR', {
        reason: 'Unsupported manufacturer',
        manufacturer: manufacturerValue,
        supportedManufacturers: this.registry.getRegisteredManufacturerIds(),
      });
    }

    return adapter.convert(rawData, context);
  }

  /**
   * Decodes RawData with the adapter of a device ID (MT201, BPT216, etc.).
   *
   * @throws DATA_CONVERSION_ERROR - If no corresponding adapter exists
   */
  convertByDeviceId(rawData: RawData, deviceId: string, context: AdapterContext): DecodedShot {
    const adapter = this.registry.getAdapterByDeviceId(deviceId);

    if (!adapter) {
      throw ErrorCatalog.createError('DATA_CONVERSION_ERROR', {
        reason: 'Unknown or unsupported device ID',
        deviceId,
        supportedDevices: this.registry.getRegisteredDeviceIds(),
      });
    }

    return adapter.convert(rawData, context);
  }
}
