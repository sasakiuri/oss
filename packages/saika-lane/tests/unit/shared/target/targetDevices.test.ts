// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  findTargetDeviceDefinition,
  CONNECTABLE_MANUFACTURERS,
  DEVICE_DEFINITIONS,
  IMMEDIATE_SHOT_FEEDBACK_DEVICE_IDS,
  isConnectableProfile,
  requiresInventoryReview,
} from '@/shared/target/targetDevices';

describe('targetDevices', () => {
  it('keeps the device ids, aliases and manufacturers in their published order', () => {
    expect(
      DEVICE_DEFINITIONS.map(({ id, aliases, manufacturer }) => ({ id, aliases: aliases ?? [], manufacturer })),
    ).toEqual([
      { id: 'MT201', aliases: [], manufacturer: 'KOHTO' },
      { id: 'BPT216', aliases: ['BP216'], manufacturer: 'KOHTO' },
      { id: 'BPT216_RS232', aliases: [], manufacturer: 'KOHTO' },
      { id: 'HS10', aliases: [], manufacturer: 'SIUS' },
      { id: 'HS25', aliases: [], manufacturer: 'SIUS' },
      { id: 'MEYTON_DEFAULT', aliases: [], manufacturer: 'MEYTON' },
      { id: 'DISAG_DEFAULT', aliases: [], manufacturer: 'DISAG' },
      { id: 'DISAG_KT_RDT_ZIE_1_RIFLE', aliases: [], manufacturer: 'DISAG' },
      { id: 'DISAG_KT_RDT_ZIE_1_PISTOL', aliases: [], manufacturer: 'DISAG' },
      { id: 'CUSTOM', aliases: [], manufacturer: 'CUSTOM' },
    ]);
  });

  it('preserves the lookup, connection parameters and selectable disciplines of every device', () => {
    const standard = ['AIR_RIFLE_10M', 'AIR_PISTOL_10M', 'RIFLE_50M', 'PISTOL_25M'];
    expect(
      DEVICE_DEFINITIONS.map(({ displayName, serialConfig, supportedDisciplines }) => [
        displayName,
        serialConfig.baudRate,
        supportedDisciplines,
      ]),
    ).toEqual([
      ['Kohto Electronics MT201', 9600, ['BEAM_RIFLE_10M']],
      ['Kohto Electronics BPT-216 (BP-217 I/F)', 115200, ['BEAM_PISTOL_10M']],
      ['Kohto Electronics BPT-216 (RS-232C)', 9600, ['BEAM_PISTOL_10M']],
      ['SIUS HS10', 9600, ['AIR_RIFLE_10M', 'AIR_PISTOL_10M']],
      ['SIUS HS25', 9600, ['PISTOL_25M']],
      ['Meyton Standard', 19200, standard],
      ['DISAG Standard', 9600, standard],
      ['DISAG RedDot Rifle', 9600, ['AIR_RIFLE_10M']],
      ['DISAG RedDot Pistol', 9600, ['AIR_PISTOL_10M']],
      [
        'Custom Device',
        9600,
        [
          'AIR_RIFLE_10M',
          'AIR_PISTOL_10M',
          'RIFLE_50M',
          'RIFLE_300M',
          'PISTOL_50M',
          'PISTOL_25M',
          'BEAM_RIFLE_10M',
          'BEAM_PISTOL_10M',
        ],
      ],
    ]);
    for (const definition of DEVICE_DEFINITIONS) {
      expect(definition.serialConfig).toMatchObject({ dataBits: 8, stopBits: 1, parity: 'none' });
      expect(findTargetDeviceDefinition(definition.id)).toBe(definition);
    }
    expect(findTargetDeviceDefinition('BP216')).toBe(findTargetDeviceDefinition('BPT216'));
    expect(findTargetDeviceDefinition('missing')).toBeUndefined();
  });
  it('names a protocol and an adapter together for each device that offers a serial connection', () => {
    expect(
      DEVICE_DEFINITIONS.map(({ id, protocol, adapter }) => ({ id, protocol, adapter })).filter(
        ({ protocol, adapter }) => protocol !== undefined || adapter !== undefined,
      ),
    ).toEqual([
      { id: 'MT201', protocol: 'MT201', adapter: 'MT201' },
      { id: 'BPT216', protocol: 'BPT216', adapter: 'BPT216' },
      { id: 'BPT216_RS232', protocol: 'BPT216', adapter: 'BPT216' },
      { id: 'DISAG_KT_RDT_ZIE_1_RIFLE', protocol: 'DISAG_RED_DOT', adapter: 'DISAG_RED_DOT' },
      { id: 'DISAG_KT_RDT_ZIE_1_PISTOL', protocol: 'DISAG_RED_DOT', adapter: 'DISAG_RED_DOT' },
    ]);
  });

  it('gives immediate shot feedback for the decoded Kohto and RedDot targets, including the legacy BP216 id', () => {
    expect([...IMMEDIATE_SHOT_FEEDBACK_DEVICE_IDS]).toEqual([
      'MT201',
      'BPT216',
      'BP216',
      'BPT216_RS232',
      'DISAG_KT_RDT_ZIE_1_RIFLE',
      'DISAG_KT_RDT_ZIE_1_PISTOL',
    ]);
  });
});

describe('connectable profiles', () => {
  it('offers the manufacturers that have a device with a serial connection', () => {
    expect(CONNECTABLE_MANUFACTURERS).toEqual(['KOHTO', 'DISAG']);
  });

  it.each([
    [{ manufacturer: 'KOHTO', deviceId: '' }, true, false],
    [{ manufacturer: 'KOHTO', deviceId: 'MT201' }, true, false],
    [{ manufacturer: 'KOHTO', deviceId: 'BP216' }, true, false],
    [{ manufacturer: 'DISAG', deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE' }, true, false],
    [{ manufacturer: 'DISAG', deviceId: 'DISAG_DEFAULT' }, false, false],
    [{ manufacturer: 'DISAG', deviceId: 'MT201' }, false, false],
    [{ manufacturer: 'KOHTO', deviceId: 'UNKNOWN' }, false, false],
    [{ manufacturer: 'SIUS', deviceId: '' }, false, false],
    [{ manufacturer: 'SIUS', deviceId: 'HS10' }, false, true],
    [{ manufacturer: 'MEYTON', deviceId: 'MEYTON_DEFAULT' }, false, false],
    [{ manufacturer: 'CUSTOM', deviceId: 'CUSTOM' }, false, false],
  ] as const)('%j connects: %s, needs an inventory review: %s', (profile, connectable, review) => {
    expect(isConnectableProfile(profile)).toBe(connectable);
    expect(requiresInventoryReview(profile)).toBe(review);
  });
});
