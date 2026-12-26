// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { resolveSavedConnectionPort } from '@/shared/settings/resolveSavedConnectionPort';

describe('resolveSavedConnectionPort', () => {
  it('resolves a moved device by serial number', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        serialNumber: 'ABC123',
      },
      [
        { path: '/dev/ttyUSB1', serialNumber: 'ABC123', vendorId: '0403', productId: '6001' },
        { path: '/dev/ttyUSB0', serialNumber: 'DEF456', vendorId: '067b', productId: '2303' },
      ],
    );

    expect(result).toEqual({
      portName: '/dev/ttyUSB1',
      matchedBy: 'serialNumber',
    });
  });

  it('does not identify an individual unit from its model', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        vendorId: '0403',
        productId: '6001',
      },
      [
        { path: '/dev/ttyUSB2', vendorId: '0403', productId: '6001' },
        { path: '/dev/ttyUSB1', vendorId: '067b', productId: '2303' },
      ],
    );

    expect(result).toBeNull();
  });

  it('does not identify one of two identical models from a saved path', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        vendorId: '0403',
        productId: '6001',
      },
      [
        { path: '/dev/ttyUSB0', vendorId: '0403', productId: '6001' },
        { path: '/dev/ttyUSB1', vendorId: '0403', productId: '6001' },
      ],
    );

    expect(result).toBeNull();
  });

  it('rejects duplicate serials even when one unit has taken the saved path', () => {
    expect(
      resolveSavedConnectionPort({ portName: 'COM5', serialNumber: 'ARCHIVE-A' }, [
        { path: 'COM5', serialNumber: 'ARCHIVE-A' },
        { path: 'COM6', serialNumber: 'ARCHIVE-A' },
      ]),
    ).toBeNull();
  });

  it('returns null when the saved device cannot be resolved confidently', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        vendorId: '0403',
        productId: '6001',
      },
      [
        { path: '/dev/ttyUSB1', vendorId: '0403', productId: '6001' },
        { path: '/dev/ttyUSB2', vendorId: '0403', productId: '6001' },
      ],
    );

    expect(result).toBeNull();
  });

  it('requires a registered identity before matching a reused path', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: 'COM3',
      },
      [
        { path: 'COM3', vendorId: '0403', productId: '6001' },
        { path: 'COM4', vendorId: '067b', productId: '2303' },
      ],
    );

    expect(result).toBeNull();
  });

  it('does not fall back to the saved path when stronger identifiers contradict the current device', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      [
        { path: '/dev/ttyUSB0', serialNumber: 'DEF456', vendorId: '067b', productId: '2303' },
        { path: '/dev/ttyUSB1', serialNumber: 'GHI789', vendorId: '1234', productId: '5678' },
      ],
    );

    expect(result).toBeNull();
  });

  it('does not fall back to vendor/product when a saved serial number contradicts the only candidate device', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      [
        { path: '/dev/ttyUSB2', serialNumber: 'DEF456', vendorId: '0403', productId: '6001' },
        { path: '/dev/ttyUSB3', serialNumber: 'GHI789', vendorId: '067b', productId: '2303' },
      ],
    );

    expect(result).toBeNull();
  });

  it('does not fall back to vendor/product when the only candidate cannot confirm the saved serial number', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      [
        { path: '/dev/ttyUSB2', vendorId: '0403', productId: '6001' },
        { path: '/dev/ttyUSB3', serialNumber: 'GHI789', vendorId: '067b', productId: '2303' },
      ],
    );

    expect(result).toBeNull();
  });

  it('requires the registered serial even when model and path still match', () => {
    const result = resolveSavedConnectionPort(
      {
        portName: '/dev/ttyUSB0',
        serialNumber: 'ABC123',
        vendorId: '0403',
        productId: '6001',
      },
      [
        { path: '/dev/ttyUSB0', vendorId: '0403', productId: '6001' },
        { path: '/dev/ttyUSB1', serialNumber: 'DEF456', vendorId: '067b', productId: '2303' },
      ],
    );

    expect(result).toBeNull();
  });
});
