// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BPT216Adapter } from '@/main/modules/target/adapters/BPT216Adapter';
import { DisagAdapter } from '@/main/modules/target/adapters/DisagAdapter';
import type { ITargetAdapter } from '@/main/modules/target/adapters/ITargetAdapter';
import { MT201Adapter } from '@/main/modules/target/adapters/MT201Adapter';
import { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import { targetModule } from '@/main/modules/target/target.module';
import { DEVICE_DEFINITIONS } from '@/shared/target/targetDevices';

import { createMockAdapterRegistry } from '../../../helpers/mockDependencies';

describe('target.module', () => {
  let adapterRegistry: ReturnType<typeof createMockAdapterRegistry>;

  beforeEach(() => {
    adapterRegistry = createMockAdapterRegistry();
  });

  describe('metadata', () => {
    it('should have name "target"', () => {
      expect(targetModule.name).toBe('target');
    });

    it('should declare adapterRegistry dependency', () => {
      expect(targetModule.deps).toEqual(['adapterRegistry']);
    });
  });

  describe('register', () => {
    it('should not throw when called with adapterRegistry', () => {
      expect(() => {
        targetModule.register({ adapterRegistry });
      }).not.toThrow();
    });

    it('keeps the custom serial reader disabled', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.registerAdapter).not.toHaveBeenCalledWith('CUSTOM', expect.any(Object));
    });

    it('should register KOHTO adapter', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.registerAdapter).toHaveBeenCalledWith('KOHTO', expect.any(Object));
    });

    it('should register DISAG adapter', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.registerAdapter).toHaveBeenCalledWith('DISAG', expect.any(Object));
    });

    it('should assign MT201 device to KOHTO adapter', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.assignDeviceAdapter).toHaveBeenCalledWith('MT201', 'KOHTO');
    });

    it('should register both BPT-216 connection profiles and the legacy ID with a dedicated adapter', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.registerDeviceAdapter).toHaveBeenCalledWith('BPT216', expect.any(BPT216Adapter));
      expect(adapterRegistry.registerDeviceAdapter).toHaveBeenCalledWith('BPT216_RS232', expect.any(BPT216Adapter));
      expect(adapterRegistry.registerDeviceAdapter).toHaveBeenCalledWith('BP216', expect.any(BPT216Adapter));
    });

    it('does not enable a custom device through its saved ID', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.assignDeviceAdapter).not.toHaveBeenCalledWith('CUSTOM', 'CUSTOM');
    });

    it('should assign both supported RedDot profiles to the DISAG adapter', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.assignDeviceAdapter).toHaveBeenCalledWith('DISAG_KT_RDT_ZIE_1_RIFLE', 'DISAG');
      expect(adapterRegistry.assignDeviceAdapter).toHaveBeenCalledWith('DISAG_KT_RDT_ZIE_1_PISTOL', 'DISAG');
      expect(adapterRegistry.assignDeviceAdapter).not.toHaveBeenCalledWith('DISAG_DEFAULT', 'DISAG');
      expect(adapterRegistry.assignDeviceAdapter).not.toHaveBeenCalledWith('RDT_ZIE1_PISTOL', 'DISAG');
    });

    it('registers the two supported manufacturers', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.registerAdapter).toHaveBeenCalledTimes(2);
    });

    it('registers a device adapter for every definition that declares one, and none for the others', () => {
      targetModule.register({ adapterRegistry });

      const assigned = vi.mocked(adapterRegistry.assignDeviceAdapter).mock.calls;
      const registered = vi.mocked(adapterRegistry.registerDeviceAdapter).mock.calls.map(([deviceId]) => deviceId);
      expect(new Map(assigned)).toEqual(
        new Map([
          ['MT201', 'KOHTO'],
          ['DISAG_KT_RDT_ZIE_1_RIFLE', 'DISAG'],
          ['DISAG_KT_RDT_ZIE_1_PISTOL', 'DISAG'],
        ]),
      );
      expect(registered.sort()).toEqual(['BP216', 'BPT216', 'BPT216_RS232']);
      expect(
        new Set(vi.mocked(adapterRegistry.registerDeviceAdapter).mock.calls.map(([, adapter]) => adapter)).size,
      ).toBe(1);
    });

    it('assigns three manufacturer-backed device adapters', () => {
      targetModule.register({ adapterRegistry });

      expect(adapterRegistry.assignDeviceAdapter).toHaveBeenCalledTimes(3);
      expect(adapterRegistry.registerDeviceAdapter).toHaveBeenCalledTimes(3);
    });
  });

  describe('adapter resolution', () => {
    const registry = new AdapterRegistry();
    targetModule.register({ adapterRegistry: registry });

    const devices: ReadonlyArray<readonly [string, (new () => ITargetAdapter) | undefined]> = [
      ['MT201', MT201Adapter],
      ['BPT216', BPT216Adapter],
      ['BP216', BPT216Adapter],
      ['BPT216_RS232', BPT216Adapter],
      ['HS10', undefined],
      ['HS25', undefined],
      ['MEYTON_DEFAULT', undefined],
      ['DISAG_DEFAULT', undefined],
      ['DISAG_KT_RDT_ZIE_1_RIFLE', DisagAdapter],
      ['DISAG_KT_RDT_ZIE_1_PISTOL', DisagAdapter],
      ['CUSTOM', undefined],
    ];

    it('lists every device id and alias', () => {
      expect(new Set(devices.map(([deviceId]) => deviceId))).toEqual(
        new Set(DEVICE_DEFINITIONS.flatMap((definition) => [definition.id, ...(definition.aliases ?? [])])),
      );
    });

    it.each(devices)('resolves the adapter of device %s', (deviceId, adapter) => {
      expect(registry.getAdapterByDeviceId(deviceId)?.constructor).toBe(adapter);
    });

    it.each([
      ['KOHTO', MT201Adapter],
      ['DISAG', DisagAdapter],
      ['SIUS', undefined],
      ['MEYTON', undefined],
      ['CUSTOM', undefined],
    ] as const)('resolves the adapter of a %s profile without a device ID', (manufacturer, adapter) => {
      expect(registry.getAdapter(manufacturer)?.constructor).toBe(adapter);
    });

    it('shares one adapter instance per reader', () => {
      expect(registry.getAdapterByDeviceId('MT201')).toBe(registry.getAdapter('KOHTO'));
      expect(registry.getAdapterByDeviceId('DISAG_KT_RDT_ZIE_1_RIFLE')).toBe(registry.getAdapter('DISAG'));
      expect(registry.getAdapterByDeviceId('DISAG_KT_RDT_ZIE_1_PISTOL')).toBe(registry.getAdapter('DISAG'));
      expect(registry.getAdapterByDeviceId('BP216')).toBe(registry.getAdapterByDeviceId('BPT216'));
      expect(registry.getAdapterByDeviceId('BPT216_RS232')).toBe(registry.getAdapterByDeviceId('BPT216'));
    });
  });
});
