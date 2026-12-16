// SPDX-License-Identifier: MIT
import { USBConnectionManager } from '@/main/modules/connection/infra/usb/USBConnectionManager';
import { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import { DataConversionService } from '@/main/modules/target/infra/DataConversionService';
import { SerialDataParser } from '@/main/modules/target/infra/SerialDataParser';
import { targetModule } from '@/main/modules/target/target.module';

/** Builds the target connection as the composition root does, with the adapters the target module registers. */
export function createTargetConnection(): USBConnectionManager {
  const adapterRegistry = new AdapterRegistry();
  targetModule.register({ adapterRegistry });
  return new USBConnectionManager({
    adapters: adapterRegistry,
    dataParser: new SerialDataParser(SerialDataParser.defaultParsers()),
    dataConverter: new DataConversionService(adapterRegistry),
  });
}
