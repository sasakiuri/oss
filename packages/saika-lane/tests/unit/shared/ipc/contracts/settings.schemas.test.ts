// SPDX-License-Identifier: MIT
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';

import { mqttContract, type MqttSettings } from '@/shared/ipc/contracts/mqtt.contract';
import {
  AppSettingsDraftSchema,
  AppSettingsInputSchema,
  AppSettingsSchema,
  ConnectionSettingsSchema,
  PrintSettingsSchema,
  settingsContract,
  type AppSettingsDraftDto,
  type AppSettingsDto,
  type AppSettingsInputDto,
  type ConnectionSettingsDto,
  type PrintSettingsDto,
  type UserPreferencesDto,
} from '@/shared/ipc/contracts/settings.contract';
import type { Discipline, TargetManufacturer } from '@/shared/ipc/schemas/common';

const LANE_ID = '550e8400-e29b-41d4-a716-446655440000';

const connection = {
  complete: {
    portName: 'COM3',
    manufacturer: 'DISAG',
    deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
    serialNumber: 'SN-1',
    vendorId: '0403',
    productId: '6001',
  },
  portAndManufacturerOnly: { portName: 'COM3', manufacturer: 'SIUS' },
  emptyStrings: { portName: '', manufacturer: 'KOHTO', deviceId: '', serialNumber: '', vendorId: '', productId: '' },
  undefinedField: { portName: 'COM3', manufacturer: 'KOHTO', deviceId: undefined },
  extraField: { portName: 'COM3', manufacturer: 'MEYTON', deviceId: 'D', baudRate: 9600 },
  empty: {},
  unknownManufacturer: { portName: 'COM3', manufacturer: 'ACME', deviceId: '', serialNumber: '', vendorId: '' },
  wrongTypes: { portName: 3, manufacturer: null, deviceId: null, serialNumber: 1, vendorId: true, productId: [] },
  notAnObject: 'COM3',
};

const userPreferences = {
  complete: { laneNumber: 7, discipline: 'AIR_RIFLE_10M', competitionTypeId: 'AR60', audioVolume: 80 },
  nullDiscipline: { laneNumber: 1, discipline: null, competitionTypeId: '', audioVolume: 50 },
  volumeBounds: { laneNumber: 1, discipline: 'PISTOL_25M', competitionTypeId: '', audioVolume: 0 },
  volumeTop: { audioVolume: 100 },
  volumeOnly: { audioVolume: 30 },
  laneOnly: { laneNumber: 12 },
  empty: {},
  outOfRange: { laneNumber: 0, discipline: 'AIR_RIFLE_10M', competitionTypeId: 'AR60', audioVolume: 101 },
  belowRange: { laneNumber: -2, audioVolume: -1 },
  fractional: { laneNumber: 1.5, discipline: 'AIR_RIFLE_10M', competitionTypeId: 'AR60', audioVolume: 50.5 },
  unknownDiscipline: { laneNumber: 2, discipline: 'DARTS', competitionTypeId: 'X', audioVolume: 10 },
  wrongTypes: { laneNumber: '3', discipline: 5, competitionTypeId: null, audioVolume: '50' },
  extraField: { laneNumber: 3, theme: 'dark' },
};

const mqtt = {
  complete: {
    enabled: true,
    brokerUrl: 'mqtts://broker.local:8883',
    laneAlias: 'Lane 7',
    autoConnect: true,
    laneId: LANE_ID,
  },
  withoutLaneId: { enabled: false, brokerUrl: 'mqtt://broker.local', laneAlias: '', autoConnect: false },
  emptyBroker: { enabled: false, brokerUrl: '', laneAlias: '', autoConnect: false, laneId: LANE_ID },
  enabledAndBrokerOnly: { enabled: true, brokerUrl: 'mqtt://broker.local', laneId: LANE_ID },
  laneIdOnly: { laneId: LANE_ID },
  empty: {},
  httpBroker: { enabled: true, brokerUrl: 'http://broker.local', laneAlias: 'A', autoConnect: true, laneId: LANE_ID },
  credentialsInBroker: {
    enabled: true,
    brokerUrl: 'mqtt://user:secret@broker.local',
    laneAlias: 'A',
    autoConnect: false,
    laneId: LANE_ID,
  },
  invalidLaneId: { enabled: false, brokerUrl: '', laneAlias: '', autoConnect: false, laneId: 'lane-7' },
  wrongTypes: { enabled: 'yes', brokerUrl: 1883, laneAlias: null, autoConnect: 0, laneId: 7 },
  extraField: { enabled: false, brokerUrl: '', laneAlias: '', autoConnect: false, laneId: LANE_ID, qos: 1 },
};

const printing = {
  complete: {
    deviceName: 'Office printer',
    pageSize: 'A5',
    landscape: true,
    copies: 3,
    color: true,
    duplexMode: 'longEdge',
  },
  copiesOnly: { copies: 99 },
  empty: {},
  outOfRange: { copies: 0 },
  aboveRange: { copies: 100 },
  fractional: { copies: 1.5 },
  unknownEnums: { pageSize: 'B5', duplexMode: 'both' },
  wrongTypes: { deviceName: null, landscape: 'yes', color: 1 },
};

type Cases = Record<string, unknown>;

const sections = { connection, userPreferences, mqtt, printing } satisfies Record<string, Cases>;

/** Documents that differ from a complete one in one section at a time, plus the empty and missing cases. */
function documents(): Cases {
  const complete = {
    connection: connection.complete,
    userPreferences: userPreferences.complete,
    mqtt: mqtt.complete,
    printing: printing.complete,
  };
  const cases: Cases = { complete, empty: {}, notAnObject: null };
  for (const [section, sectionCases] of Object.entries(sections)) {
    cases[`${section}=missing`] = Object.fromEntries(Object.entries(complete).filter(([key]) => key !== section));
    for (const [name, value] of Object.entries(sectionCases)) {
      cases[`${section}=${name}`] = { ...complete, [section]: value };
    }
  }
  return cases;
}

const wrap = (cases: Cases, toInput: (value: unknown) => unknown): Cases =>
  Object.fromEntries(Object.entries(cases).map(([name, value]) => [name, toInput(value)]));
const asQueryData = (value: unknown) => ({ success: true, data: value });

const procedures = settingsContract.procedures;
const pinned: [name: string, schema: z.ZodType, cases: Cases][] = [
  ['ConnectionSettingsSchema', ConnectionSettingsSchema, connection],
  ['PrintSettingsSchema', PrintSettingsSchema, printing],
  ['AppSettingsInputSchema', AppSettingsInputSchema, documents()],
  ['AppSettingsDraftSchema', AppSettingsDraftSchema, documents()],
  ['AppSettingsSchema', AppSettingsSchema, documents()],
  ['AppSettingsDraftSchema.connection', AppSettingsDraftSchema.shape.connection.removeDefault(), connection],
  [
    'AppSettingsDraftSchema.userPreferences',
    AppSettingsDraftSchema.shape.userPreferences.removeDefault(),
    userPreferences,
  ],
  ['AppSettingsDraftSchema.mqtt', AppSettingsDraftSchema.shape.mqtt.removeDefault(), mqtt],
  ['AppSettingsSchema.userPreferences', AppSettingsSchema.shape.userPreferences, userPreferences],
  ['AppSettingsSchema.mqtt', AppSettingsSchema.shape.mqtt, mqtt],
  [
    'settings.savePrintSettings.input',
    procedures.savePrintSettings.input,
    wrap(printing, (settings) => ({ settings })),
  ],
  [
    'settings.saveConnectionSettings.input',
    procedures.saveConnectionSettings.input,
    wrap(connection, (settings) => ({ settings })),
  ],
  ['settings.getConnectionSettings.output', procedures.getConnectionSettings.output, wrap(connection, asQueryData)],
  [
    'settings.saveUserPreferences.input',
    procedures.saveUserPreferences.input,
    wrap(userPreferences, (preferences) => ({ preferences })),
  ],
  ['settings.getUserPreferences.output', procedures.getUserPreferences.output, wrap(userPreferences, asQueryData)],
  ['settings.saveAppSettings.input', procedures.saveAppSettings.input, wrap(documents(), (settings) => ({ settings }))],
  ['settings.getAppSettings.output', procedures.getAppSettings.output, wrap(documents(), asQueryData)],
  [
    'settings.reviewSoftwareInventory.input',
    procedures.reviewSoftwareInventory.input,
    wrap(connection, (profile) => ({ profile, original: '{}' })),
  ],
  [
    'settings.getReviewedSoftwareInventory.input',
    procedures.getReviewedSoftwareInventory.input,
    wrap(connection, (profile) => ({ profile })),
  ],
  ['mqtt.saveMqttSettings.input', mqttContract.procedures.saveMqttSettings.input, mqtt],
  ['mqtt.getMqttSettings.output', mqttContract.procedures.getMqttSettings.output, wrap(mqtt, asQueryData)],
];

describe('settings schemas', () => {
  it('parse every section case to the pinned data or issues', async () => {
    const lines = pinned.flatMap(([name, schema, cases]) =>
      Object.entries(cases).map(([caseName, value]) => {
        const result = schema.safeParse(value);
        const outcome = result.success ? { data: result.data } : { issues: result.error.issues };
        return `${name} ${caseName} ${JSON.stringify(outcome)}`;
      }),
    );

    // Each line is what settings.json normalization and IPC validation produce: a change here changes the
    // stored document or the accepted IPC payloads. Review it before running `vitest -u`.
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('./settings.schemas.txt');
  });

  it('keep the inferred setting types', () => {
    interface Connection {
      portName: string;
      manufacturer: TargetManufacturer;
      deviceId: string;
      serialNumber: string;
      vendorId: string;
      productId: string;
    }
    interface Preferences {
      laneNumber: number;
      discipline: Discipline | null;
      competitionTypeId: string;
      audioVolume: number;
    }
    interface MqttDraft {
      enabled: boolean;
      brokerUrl: string;
      laneAlias: string;
      autoConnect: boolean;
      laneId?: string | undefined;
    }
    interface Mqtt {
      enabled: boolean;
      brokerUrl: string;
      laneAlias: string;
      autoConnect: boolean;
      laneId: string;
    }

    expectTypeOf<ConnectionSettingsDto>().toEqualTypeOf<{
      portName: string;
      manufacturer: TargetManufacturer;
      deviceId?: string | undefined;
      serialNumber?: string | undefined;
      vendorId?: string | undefined;
      productId?: string | undefined;
    }>();
    expectTypeOf<UserPreferencesDto>().toEqualTypeOf<{
      laneNumber?: number | undefined;
      discipline?: Discipline | undefined;
      competitionTypeId?: string | undefined;
      audioVolume?: number | undefined;
    }>();
    expectTypeOf<AppSettingsInputDto>().toEqualTypeOf<{
      connection: Connection;
      userPreferences: Preferences;
      mqtt: MqttDraft;
      printing?: PrintSettingsDto | undefined;
    }>();
    expectTypeOf<AppSettingsDraftDto>().toEqualTypeOf<{
      printing: PrintSettingsDto;
      connection: Connection;
      userPreferences: Preferences;
      mqtt: MqttDraft;
    }>();
    expectTypeOf<AppSettingsDto>().toEqualTypeOf<{
      printing: PrintSettingsDto;
      connection: Connection;
      userPreferences: Preferences;
      mqtt: Mqtt;
    }>();
    expectTypeOf<MqttSettings>().toEqualTypeOf<Mqtt>();
  });
});
