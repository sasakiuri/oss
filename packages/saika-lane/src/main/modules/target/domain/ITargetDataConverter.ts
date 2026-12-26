// SPDX-License-Identifier: Apache-2.0
import type { AdapterContext, DecodedShot } from './AdapterContext';
import type { RawData } from './RawData';

/** Decodes a received target record through the registered device adapters. */
export interface ITargetDataConverter {
  /** @throws DATA_CONVERSION_ERROR when no adapter is registered for the record's manufacturer. */
  convert(rawData: RawData, context: AdapterContext): DecodedShot;
  /** @throws DATA_CONVERSION_ERROR when no adapter is registered for the device. */
  convertByDeviceId(rawData: RawData, deviceId: string, context: AdapterContext): DecodedShot;
}
