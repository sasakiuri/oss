// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { eventsContract, mqttContract } from '@/shared/ipc/contracts';
import { DirectorMembershipDtoSchema } from '@/shared/ipc/contracts/mqtt.contract';

describe('MQTT broker address', () => {
  const laneId = '550e8400-e29b-41d4-a716-446655440000';
  const { connectMqtt, saveMqttSettings } = mqttContract.procedures;

  it.each(['mqtt://broker?clientId=other', 'mqtt://broker/#', 'mqtt://broker:0', 'mqtts://', 'mqtt://name@host'])(
    'rejects %s for both connection and storage',
    (brokerUrl) => {
      expect(connectMqtt.input.safeParse({ brokerUrl }).success).toBe(false);
      expect(saveMqttSettings.input.safeParse({ laneId, enabled: true, brokerUrl }).success).toBe(false);
    },
  );

  it('allows an empty saved address but requires a destination to connect', () => {
    expect(saveMqttSettings.input.safeParse({ laneId, enabled: false, brokerUrl: '' }).success).toBe(true);
    expect(connectMqtt.input.safeParse({ brokerUrl: '' }).success).toBe(false);
    expect(connectMqtt.input.safeParse({ brokerUrl: 'mqtts://[::1]:8883' }).success).toBe(true);
  });
});

describe('Director membership contract', () => {
  it.each([null, 'competition-1'])('accepts membership %s in the query and event', (competitionId) => {
    const membership = { competitionId, revision: 1 };
    expect(
      mqttContract.procedures.getDirectorMembership.output.safeParse({ success: true, data: membership }).success,
    ).toBe(true);
    expect(eventsContract.events.directorMembershipChanged.schema.parse(membership)).toEqual(membership);
  });

  it.each([
    { competitionId: '', revision: 0 },
    { competitionId: null, revision: -1 },
    { competitionId: null, revision: 0.5 },
    { revision: 0 },
  ])('rejects invalid membership %j', (membership) => {
    expect(DirectorMembershipDtoSchema.safeParse(membership).success).toBe(false);
  });
});

describe('incident reports', () => {
  it.each([
    ['requestRangeOfficer', { category: 'SAFETY' }],
    ['declareQualificationMalfunction', {}],
    ['declareEstComplaint', { issue: 'SHOT_VALUE' }],
  ] as const)('limits %s messages after trimming', (command, fields) => {
    const { input } = mqttContract.procedures[command];
    const message = 'w'.repeat(500);
    expect(input.parse(fields)).toEqual(fields);
    expect(input.parse({ ...fields, message: ` ${message} ` })).toEqual({ ...fields, message });
    expect(input.safeParse({ ...fields, message: message + 'w' }).success).toBe(false);
  });
  it('requires a specific reason for a new request or complaint', () => {
    expect(mqttContract.procedures.requestRangeOfficer.input.safeParse({ category: null }).success).toBe(false);
    expect(mqttContract.procedures.declareEstComplaint.input.safeParse({ issue: null }).success).toBe(false);
  });
});
