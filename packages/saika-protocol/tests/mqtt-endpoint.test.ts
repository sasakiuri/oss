// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { parseMqttEndpoint } from '../src/mqtt-endpoint';

describe('MQTT broker endpoints', () => {
  it.each([
    ['mqtt://localhost', 'mqtt', 'localhost', 1883],
    ['mqtt://127.0.0.1:1/', 'mqtt', '127.0.0.1', 1],
    ['mqtts://venue-broker.local', 'mqtts', 'venue-broker.local', 8883],
    ['mqtts://[::1]:65535', 'mqtts', '::1', 65535],
    ['MQTTS://[2001:db8::2]/', 'mqtts', '2001:db8::2', 8883],
  ] as const)('extracts only the connection fields from %s', (url, protocol, hostname, port) => {
    expect(parseMqttEndpoint(url)).toEqual({ protocol, hostname, port });
  });

  it.each([
    '',
    'https://broker',
    'mqtt://',
    'mqtt://:1883',
    'mqtt://broker:',
    'mqtt://broker:0',
    'mqtt://broker:65536',
    'mqtt://[bad]',
    'mqtt://host..local',
    'mqtt://broker/../',
    'mqtt://broker/topic',
    'mqtt://broker?',
    'mqtts://broker#',
    'mqtt://broker?clientId=other',
    'mqtt://@broker',
    'mqtt://user:password@broker',
    'mqtt://u%40v@host',
    'mqtt://%62roker',
    'mqtt://broker\\path',
    'mqtt://bro\nker',
    'mqtt://br\toker',
    'mqtt://broker ',
    'mqtt://broker\u0000',
    'mqtt://' + 'x'.repeat(64) + '.local',
  ])('rejects non-endpoint input %j', (url) => {
    expect(parseMqttEndpoint(url)).toBeNull();
  });
});
