// SPDX-License-Identifier: Apache-2.0
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';
import { describe, expect, it } from 'vitest';

import {
  EmbeddedMqttAccessPolicy,
  embeddedMqttSecurityFromEnvironment,
} from '@/main/modules/mqtt/domain/EmbeddedMqttAccessPolicy';

const laneId = '11111111-1111-4111-8111-111111111111';
const otherLaneId = '22222222-2222-4222-8222-222222222222';

function requiredPolicy(): EmbeddedMqttAccessPolicy {
  return new EmbeddedMqttAccessPolicy({
    mode: 'REQUIRED',
    accounts: [
      { username: 'director', password: 'director-secret', role: 'DIRECTOR' },
      { username: 'lane', password: 'lane-secret', role: 'LANE' },
    ],
  });
}

describe('EmbeddedMqttAccessPolicy', () => {
  it('separates Lane IDs and Director IDs before granting a clean session', () => {
    const policy = requiredPolicy();
    const lane = { role: 'LANE', username: 'lane' } as const;
    const director = { role: 'DIRECTOR', username: 'director' } as const;
    const clientId = 'saika-lane-' + laneId;
    expect(policy.canConnect(lane, clientId, true)).toBe(true);
    expect(policy.canConnect(lane, 'director', true)).toBe(false);
    expect(policy.canConnect(director, clientId, true)).toBe(false);
    expect(policy.canConnect(director, 'director', true)).toBe(true);
    expect(policy.canConnect(lane, clientId, false)).toBe(false);
    expect(policy.canConnect(director, 'director', false)).toBe(false);
    const local = new EmbeddedMqttAccessPolicy({ mode: 'DISABLED' });
    expect(local.canConnect(lane, clientId, true)).toBe(true);
  });

  it('requires different secrets for the two roles and never includes the supplied password in the error', () => {
    const configure = () =>
      embeddedMqttSecurityFromEnvironment({
        SAIKA_MQTT_BROKER_AUTH_MODE: 'REQUIRED',
        SAIKA_MQTT_DIRECTOR_USERNAME: 'director',
        SAIKA_MQTT_DIRECTOR_PASSWORD: 'same-secret',
        SAIKA_MQTT_LANE_USERNAME: 'lane',
        SAIKA_MQTT_LANE_PASSWORD: 'same-secret',
      });
    expect(configure).toThrow('distinct passwords');
    expect(configure).not.toThrow('same-secret');
  });

  it('also validates accounts supplied directly to the broker', () => {
    expect(
      () =>
        new EmbeddedMqttAccessPolicy({
          mode: 'REQUIRED',
          accounts: [{ username: 'lane', password: '   ', role: 'LANE' }],
        }),
    ).toThrow('nonblank');
  });

  it('rejects one username shared across roles even when the passwords differ', () => {
    expect(
      () =>
        new EmbeddedMqttAccessPolicy({
          mode: 'REQUIRED',
          accounts: [
            { username: 'shared', password: 'director-secret', role: 'DIRECTOR' },
            { username: 'shared', password: 'lane-secret', role: 'LANE' },
          ],
        }),
    ).toThrow('usernames must be unique');
  });

  it('authenticates configured accounts without accepting missing or incorrect credentials', () => {
    const policy = requiredPolicy();

    expect(policy.authenticate('director', Buffer.from('director-secret'))).toEqual({
      username: 'director',
      role: 'DIRECTOR',
    });
    expect(policy.authenticate('lane', Buffer.from('incorrect'))).toBeNull();
    expect(policy.authenticate(undefined, undefined)).toBeNull();
  });

  it('lets a Director use Saika topics but rejects topics outside the namespace', () => {
    const policy = requiredPolicy();
    const principal = { username: 'director', role: 'DIRECTOR' } as const;

    expect(policy.canPublish(principal, 'saika-director-any', 'saika/competition/c1/command/start-match')).toBe(true);
    expect(policy.canSubscribe(principal, 'saika-director-any', 'saika/lane/+/hardware/state')).toBe(true);
    expect(policy.canPublish(principal, 'saika-director-any', 'unrelated/topic')).toBe(false);
  });

  it('limits a Lane to its own publications and acknowledgement topics', () => {
    const policy = requiredPolicy();
    const principal = { username: 'lane', role: 'LANE' } as const;
    const clientId = `saika-lane-${laneId}`;

    expect(policy.canPublish(principal, clientId, `saika/lane/${laneId}/hardware/state`)).toBe(true);
    expect(
      policy.canPublish(principal, clientId, `saika/competition/c1/command/start-match/acknowledgement/${laneId}`),
    ).toBe(true);
    expect(policy.canPublish(principal, clientId, `saika/competition/c1/lane/${laneId}/score`)).toBe(true);
    expect(policy.canPublish(principal, clientId, `saika/lane/${otherLaneId}/hardware/state`)).toBe(false);
    expect(policy.canPublish(principal, clientId, `saika/lane/${laneId}/command/join-competition`)).toBe(false);
    expect(policy.canPublish(principal, clientId, 'saika/competition/c1/command/start-match')).toBe(false);
    expect(policy.canPublish(principal, 'unbound-client', `saika/lane/${laneId}/hardware/state`)).toBe(false);
  });

  it.each([
    mqttTopics.laneHardwareState(laneId),
    mqttTopics.laneHardwareShot(laneId),
    mqttTopics.laneHardwareObservation(laneId),
    mqttTopics.laneSafetyState(laneId),
    mqttTopics.laneRangeOfficerRequest(laneId),
    mqttTopics.laneQualificationMalfunctionSignal(laneId),
    mqttTopics.laneEstComplaintSignal(laneId),
    mqttTopics.laneCommandAcknowledgement(laneId, 'join-competition'),
    mqttTopics.competitionCommandAcknowledgement('c1', 'start-match', laneId),
    mqttTopics.laneCompetitionState('c1', laneId),
    mqttTopics.laneAssignment('c1', laneId),
    mqttTopics.laneScore('c1', laneId),
    mqttTopics.competitionShot('c1', laneId),
    mqttTopics.competitionShotObservation('c1', laneId),
    mqttTopics.timedTargetState('c1', laneId),
    mqttTopics.competitionShootOffShot('c1', laneId),
    mqttTopics.qualificationRecoveryState('c1', laneId),
    mqttTopics.qualificationRecoveryShot('c1', laneId),
    mqttTopics.laneCompetitionCommandAcknowledgement('c1', laneId, 'assign-athlete'),
    mqttTopics.laneQueryResponse('c1', laneId, 'request-1'),
  ])('lets a Lane publish its own %s', (topic) => {
    const principal = { username: 'lane', role: 'LANE' } as const;
    expect(requiredPolicy().canPublish(principal, `saika-lane-${laneId}`, topic)).toBe(true);
  });

  it.each([
    `saika/lane/${laneId}/command/acknowledgement`,
    `saika/lane/${laneId}/command/join-competition/acknowledgement/extra`,
    `saika/lane/${laneId}/unknown`,
    `saika/lane/${laneId}/hardware/state/extra`,
    `saika/competition/c1/command/start-match/acknowledgement/${laneId}/extra`,
    `saika/competition/c1/command/start-match/acknowledgement/${otherLaneId}`,
    `saika/competition/c1/lane/${laneId}/command/acknowledgement`,
    `saika/competition/c1/lane/${laneId}/command/assign-athlete`,
    `saika/competition/c1/lane/${laneId}/query/request-1/request`,
    `saika/competition/c1/lane/${laneId}/unknown`,
    `saika/competition/c1/lane/${laneId}/score/extra`,
    `saika/competition/c1/lane/${otherLaneId}/score`,
    'saika/competition/c1/state',
    'saika/competition/c1/cue',
  ])('refuses a Lane publication to %s', (topic) => {
    const principal = { username: 'lane', role: 'LANE' } as const;
    expect(requiredPolicy().canPublish(principal, `saika-lane-${laneId}`, topic)).toBe(false);
  });

  it('limits a Lane subscription to shared state/commands and its own private topics', () => {
    const policy = requiredPolicy();
    const principal = { username: 'lane', role: 'LANE' } as const;
    const clientId = `saika-lane-${laneId}`;

    expect(policy.canSubscribe(principal, clientId, `saika/lane/${laneId}/command/+`)).toBe(true);
    expect(policy.canSubscribe(principal, clientId, 'saika/competition/c1/state')).toBe(true);
    expect(policy.canSubscribe(principal, clientId, 'saika/competition/c1/cue')).toBe(true);
    expect(policy.canSubscribe(principal, clientId, 'saika/competition/c1/command/+')).toBe(true);
    expect(policy.canSubscribe(principal, clientId, `saika/competition/c1/lane/${laneId}/command/+`)).toBe(true);
    expect(policy.canSubscribe(principal, clientId, `saika/competition/c1/lane/${laneId}/query/+/request`)).toBe(true);
    expect(policy.canSubscribe(principal, clientId, 'saika/competition/c1/#')).toBe(false);
    expect(policy.canSubscribe(principal, clientId, `saika/competition/c1/lane/${otherLaneId}/command/+`)).toBe(false);
  });

  it.each([
    [`saika/lane/${laneId}/command/+`, true],
    [`saika/lane/${laneId}/command/join-competition`, false],
    [`saika/lane/${laneId}/hardware/state`, false],
    [`saika/lane/${otherLaneId}/command/+`, false],
    ['saika/competition/+/state', true],
    ['saika/competition/+/command/+', true],
    ['saika/competition//state', false],
    ['saika/competition/c1', false],
    ['saika/competition/c1/state/extra', false],
    ['saika/competition/c1/command/start-match', false],
    ['saika/competition/c1/cue/+', false],
    ['saika/competition/c1/lane/+/command/+', false],
    [`saika/competition/c1/lane/${laneId}/command/assign-athlete`, false],
    [`saika/competition/c1/lane/${laneId}/command/+/acknowledgement`, false],
    [`saika/competition/c1/lane/${laneId}/query/+/response`, false],
    [`saika/competition/c1/lane/${laneId}/state`, false],
    [`other/competition/c1/state`, false],
    [`saika/vista/c1/state`, false],
  ])('decides a Lane subscription to %s as %s', (topic, allowed) => {
    const principal = { username: 'lane', role: 'LANE' } as const;
    expect(requiredPolicy().canSubscribe(principal, `saika-lane-${laneId}`, topic)).toBe(allowed);
  });

  it('matches a Lane client ID case-insensitively but compares topic Lane IDs exactly', () => {
    const policy = requiredPolicy();
    const principal = { username: 'lane', role: 'LANE' } as const;
    const lowerLaneId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const upperLaneId = lowerLaneId.toUpperCase();
    const clientId = `saika-lane-${upperLaneId}`;

    expect(policy.canSubscribe(principal, clientId, `saika/lane/${upperLaneId}/command/+`)).toBe(true);
    expect(policy.canSubscribe(principal, clientId, `saika/lane/${lowerLaneId}/command/+`)).toBe(false);
    expect(policy.canSubscribe(principal, clientId, `saika/competition/c1/lane/${upperLaneId}/query/+/request`)).toBe(
      true,
    );
    expect(policy.canSubscribe(principal, 'saika-lane-not-a-uuid', 'saika/competition/c1/state')).toBe(false);
  });

  it('builds an explicit required configuration and rejects incomplete secrets', () => {
    expect(
      embeddedMqttSecurityFromEnvironment({
        SAIKA_MQTT_BROKER_AUTH_MODE: 'required',
        SAIKA_MQTT_DIRECTOR_USERNAME: 'director',
        SAIKA_MQTT_DIRECTOR_PASSWORD: 'd-secret',
        SAIKA_MQTT_LANE_USERNAME: 'lane',
        SAIKA_MQTT_LANE_PASSWORD: 'l-secret',
      }),
    ).toEqual({
      mode: 'REQUIRED',
      accounts: [
        { username: 'director', password: 'd-secret', role: 'DIRECTOR' },
        { username: 'lane', password: 'l-secret', role: 'LANE' },
      ],
    });
    expect(() =>
      embeddedMqttSecurityFromEnvironment({
        SAIKA_MQTT_BROKER_AUTH_MODE: 'REQUIRED',
        SAIKA_MQTT_DIRECTOR_USERNAME: 'director',
        SAIKA_MQTT_DIRECTOR_PASSWORD: 'd-secret',
      }),
    ).toThrow('SAIKA_MQTT_LANE_USERNAME/SAIKA_MQTT_LANE_PASSWORD');
  });

  it.each(['', '  ', 'REQUIERD'])('rejects invalid broker authentication mode %j', (mode) => {
    expect(() => embeddedMqttSecurityFromEnvironment({ SAIKA_MQTT_BROKER_AUTH_MODE: mode })).toThrow(
      'SAIKA_MQTT_BROKER_AUTH_MODE must be DISABLED or REQUIRED',
    );
  });

  it('rejects a blank password before opening a network listener', () => {
    expect(() =>
      embeddedMqttSecurityFromEnvironment({
        SAIKA_MQTT_BROKER_AUTH_MODE: 'REQUIRED',
        SAIKA_MQTT_DIRECTOR_USERNAME: 'director',
        SAIKA_MQTT_DIRECTOR_PASSWORD: '   ',
        SAIKA_MQTT_LANE_USERNAME: 'lane',
        SAIKA_MQTT_LANE_PASSWORD: 'l-secret',
      }),
    ).toThrow('SAIKA_MQTT_DIRECTOR_PASSWORD');
  });
});
