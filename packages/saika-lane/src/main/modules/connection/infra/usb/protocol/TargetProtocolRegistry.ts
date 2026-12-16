// SPDX-License-Identifier: MIT
import type { USBConnectionConfig } from '@/main/modules/connection/domain/IUSBConnectionManager';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import { BPT216TargetProtocol } from '../bpt216/BPT216TargetProtocol';
import { MT201TargetProtocol } from '../mt201/MT201TargetProtocol';
import { RedDotTargetProtocol } from '../reddot/RedDotTargetProtocol';

import { declaresProtocol, type TargetProtocol } from './TargetProtocol';

/** Resolves a device configuration to its hardware protocol implementation. */
export class TargetProtocolRegistry {
  constructor(private readonly protocols: readonly TargetProtocol[]) {
    if (protocols.length === 0) {
      throw ErrorCatalog.createError('INVALID_TARGET', {
        reason: 'At least one target protocol is required',
      });
    }
  }

  static createDefault(): TargetProtocolRegistry {
    return new TargetProtocolRegistry([
      // Each device's definition names its protocol. RedDot also takes DISAG
      // identity mismatches, so invalid RedDot configurations fail before an
      // OS port is opened.
      new RedDotTargetProtocol(),
      new BPT216TargetProtocol(),
      new MT201TargetProtocol('MT201', (config) => declaresProtocol(config, 'MT201')),
      // Profiles without a protocol of their own, such as a Kohto profile saved
      // without a device ID, read the MT-201 line stream. USBConnectionManager
      // separately requires a matching reader.
      new MT201TargetProtocol('DIRECT_SERIAL', () => true),
    ]);
  }

  resolve(config: USBConnectionConfig): TargetProtocol {
    const protocol = this.protocols.find((candidate) => candidate.matches(config));
    if (!protocol) {
      throw ErrorCatalog.createError('INVALID_TARGET', {
        reason: 'No target protocol matches the connection configuration',
        manufacturer: config.manufacturer.value,
        deviceId: config.deviceId ?? 'unspecified',
      });
    }
    return protocol;
  }
}
