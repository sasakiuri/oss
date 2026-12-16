// SPDX-License-Identifier: MIT
/**
 * Static facts about supported target devices, shared by the main process
 * (connection, adapters) and the renderer (shot feedback). Device ids and
 * aliases are persisted in settings and sent to Director; never change them.
 */
import type { Discipline, TargetManufacturer } from '@/shared/ipc/schemas/common';

export interface SerialConfig {
  baudRate: number;
  dataBits: 5 | 6 | 7 | 8;
  stopBits: 1 | 1.5 | 2;
  parity: 'none' | 'even' | 'odd';
}

/** The protocol sessions of the connection's TargetProtocolRegistry; each delimits whole records. */
export type TargetProtocolId = 'MT201' | 'BPT216' | 'DISAG_RED_DOT';

/** The adapters the target module registers; each converts one record into a shot. */
export type TargetAdapterId = 'MT201' | 'BPT216' | 'DISAG_RED_DOT';

/**
 * Static definition of one target device. A device offers a serial connection
 * when it names both the protocol that delimits its records and the adapter
 * that converts them; otherwise it is a definition only.
 */
export interface DeviceDefinition {
  readonly id: string;
  readonly aliases?: readonly string[];
  readonly manufacturer: TargetManufacturer;
  readonly modelName: string;
  readonly displayName: string;
  readonly serialConfig: SerialConfig;
  readonly supportedDisciplines: readonly Discipline[];
  /** The protocol session that opens the port and delimits this device's records. */
  readonly protocol?: TargetProtocolId;
  /** The adapter that converts this device's records, under its id and aliases. */
  readonly adapter?: TargetAdapterId;
  /** The renderer plays the impact sound as soon as a shot frame is decoded. */
  readonly immediateShotFeedback?: true;
}

export const DEVICE_DEFINITIONS: readonly DeviceDefinition[] = [
  {
    id: 'MT201',
    manufacturer: 'KOHTO',
    modelName: 'MT201',
    displayName: 'Kohto Electronics MT201',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['BEAM_RIFLE_10M'],
    protocol: 'MT201',
    adapter: 'MT201',
    immediateShotFeedback: true,
  },
  {
    id: 'BPT216',
    aliases: ['BP216'],
    manufacturer: 'KOHTO',
    modelName: 'BPT-216',
    displayName: 'Kohto Electronics BPT-216 (BP-217 I/F)',
    serialConfig: { baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['BEAM_PISTOL_10M'],
    protocol: 'BPT216',
    adapter: 'BPT216',
    immediateShotFeedback: true,
  },
  {
    id: 'BPT216_RS232',
    manufacturer: 'KOHTO',
    modelName: 'BPT-216',
    displayName: 'Kohto Electronics BPT-216 (RS-232C)',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['BEAM_PISTOL_10M'],
    protocol: 'BPT216',
    adapter: 'BPT216',
    immediateShotFeedback: true,
  },
  {
    id: 'HS10',
    manufacturer: 'SIUS',
    modelName: 'HS10',
    displayName: 'SIUS HS10',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['AIR_RIFLE_10M', 'AIR_PISTOL_10M'],
  },
  {
    id: 'HS25',
    manufacturer: 'SIUS',
    modelName: 'HS25',
    displayName: 'SIUS HS25',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['PISTOL_25M'],
  },
  {
    id: 'MEYTON_DEFAULT',
    manufacturer: 'MEYTON',
    modelName: 'Meyton',
    displayName: 'Meyton Standard',
    serialConfig: { baudRate: 19200, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['AIR_RIFLE_10M', 'AIR_PISTOL_10M', 'RIFLE_50M', 'PISTOL_25M'],
  },
  {
    id: 'DISAG_DEFAULT',
    manufacturer: 'DISAG',
    modelName: 'DISAG',
    displayName: 'DISAG Standard',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['AIR_RIFLE_10M', 'AIR_PISTOL_10M', 'RIFLE_50M', 'PISTOL_25M'],
  },
  {
    id: 'DISAG_KT_RDT_ZIE_1_RIFLE',
    manufacturer: 'DISAG',
    modelName: 'KT RDT ZIE 1',
    displayName: 'DISAG RedDot Rifle',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['AIR_RIFLE_10M'],
    protocol: 'DISAG_RED_DOT',
    adapter: 'DISAG_RED_DOT',
    immediateShotFeedback: true,
  },
  {
    id: 'DISAG_KT_RDT_ZIE_1_PISTOL',
    manufacturer: 'DISAG',
    modelName: 'KT RDT ZIE 1',
    displayName: 'DISAG RedDot Pistol',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: ['AIR_PISTOL_10M'],
    protocol: 'DISAG_RED_DOT',
    adapter: 'DISAG_RED_DOT',
    immediateShotFeedback: true,
  },
  {
    id: 'CUSTOM',
    manufacturer: 'CUSTOM',
    modelName: 'Custom',
    displayName: 'Custom Device',
    serialConfig: { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' },
    supportedDisciplines: [
      'AIR_RIFLE_10M',
      'AIR_PISTOL_10M',
      'RIFLE_50M',
      'RIFLE_300M',
      'PISTOL_50M',
      'PISTOL_25M',
      'BEAM_RIFLE_10M',
      'BEAM_PISTOL_10M',
    ],
  },
] as const;

/** Resolves a canonical or legacy device ID to its static definition. */
export function findTargetDeviceDefinition(deviceId: string | undefined): DeviceDefinition | undefined {
  if (!deviceId) return undefined;
  return DEVICE_DEFINITIONS.find((definition) => definition.id === deviceId || definition.aliases?.includes(deviceId));
}

/** Device ids, including legacy aliases, whose shots play the impact sound as soon as they are decoded. */
export const IMMEDIATE_SHOT_FEEDBACK_DEVICE_IDS: ReadonlySet<string> = new Set(
  DEVICE_DEFINITIONS.filter((definition) => definition.immediateShotFeedback).flatMap((definition) => [
    definition.id,
    ...(definition.aliases ?? []),
  ]),
);

/** Manufacturers with a device that offers a serial connection, in definition order. */
export const CONNECTABLE_MANUFACTURERS: readonly TargetManufacturer[] = [
  ...new Set(
    DEVICE_DEFINITIONS.filter((definition) => definition.adapter).map((definition) => definition.manufacturer),
  ),
];

/** How the connection settings name each manufacturer. */
export const TARGET_MANUFACTURER_LABELS: Readonly<Record<TargetManufacturer, string>> = {
  KOHTO: 'Kohto Electronics',
  DISAG: 'DISAG RedDot',
  SIUS: 'SIUS',
  MEYTON: 'Meyton',
  CUSTOM: 'Custom',
};

/**
 * Whether a saved connection profile can connect in this version: its manufacturer offers a serial connection and
 * a saved device, if any, is a connectable device of that manufacturer.
 */
export function isConnectableProfile(profile: { manufacturer: TargetManufacturer; deviceId?: string }): boolean {
  if (!CONNECTABLE_MANUFACTURERS.includes(profile.manufacturer)) return false;
  if (!profile.deviceId) return true;
  const device = findTargetDeviceDefinition(profile.deviceId);
  return Boolean(device?.adapter) && device?.manufacturer === profile.manufacturer;
}

/** A saved SIUS device without a serial connection can have its software inventory reviewed instead. */
export function requiresInventoryReview(profile: { manufacturer: TargetManufacturer; deviceId?: string }): boolean {
  return profile.manufacturer === 'SIUS' && Boolean(profile.deviceId) && !isConnectableProfile(profile);
}
