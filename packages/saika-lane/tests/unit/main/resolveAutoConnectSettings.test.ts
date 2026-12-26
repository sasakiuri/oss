// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { resolveAutoConnectSettings } from '@/main/resolveAutoConnectSettings';

describe('resolveAutoConnectSettings', () => {
  it('requires explicit selection when a migrated registration has no individual identity', () => {
    const result = resolveAutoConnectSettings(
      {
        portName: 'COM3',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
      },
      [
        {
          path: 'COM3',
          serialNumber: 'ABC123',
          vendorId: '0403',
          productId: '6001',
        },
      ],
    );

    expect(result).toBeNull();
  });

  it('does not request persistence when the resolved settings already match the saved identity', () => {
    const result = resolveAutoConnectSettings(
      {
        portName: '/dev/ttyUSB0',
        manufacturer: 'KOHTO',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      [
        {
          path: '/dev/ttyUSB0',
          serialNumber: 'ABC123',
          vendorId: '0403',
          productId: '6001',
        },
      ],
    );

    expect(result).toMatchObject({
      portNameChanged: false,
      identityUpdated: false,
      shouldPersist: false,
    });
  });

  it('leaves auto-connect disabled when the registered serial is missing', () => {
    const result = resolveAutoConnectSettings(
      {
        portName: '/dev/ttyUSB0',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      [
        {
          path: '/dev/ttyUSB0',
          vendorId: '0403',
          productId: '6001',
        },
      ],
    );

    expect(result).toBeNull();
  });

  it('leaves auto-connect disabled when the saved port has no identity metadata', () => {
    const result = resolveAutoConnectSettings(
      {
        portName: '/dev/ttyUSB0',
        manufacturer: 'KOHTO',
        deviceId: 'MT201',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      [
        {
          path: '/dev/ttyUSB0',
        },
      ],
    );

    expect(result).toBeNull();
  });
});
