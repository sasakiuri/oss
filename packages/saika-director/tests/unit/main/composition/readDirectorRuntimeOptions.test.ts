// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { readDirectorRuntimeOptions } from '@/main/composition/readDirectorRuntimeOptions';

describe('readDirectorRuntimeOptions', () => {
  it('reads the MQTT, relay lifecycle and spectator clock settings once', () => {
    expect(
      readDirectorRuntimeOptions(
        {
          SAIKA_MQTT_BROKER_AUTH_MODE: 'required',
          SAIKA_MQTT_DIRECTOR_USERNAME: ' director ',
          SAIKA_MQTT_DIRECTOR_PASSWORD: 'director-secret',
          SAIKA_MQTT_LANE_USERNAME: 'lane',
          SAIKA_MQTT_LANE_PASSWORD: 'lane-secret',
          SAIKA_MQTT_DIRECTOR_ID: 'director-b',
          SAIKA_RELAY_ATHLETE_LIFECYCLE_MODE: 'REQUIRED',
        },
        ['electron', '.', '--spectator-clock=/profiles/node.json'],
      ),
    ).toEqual({
      mqtt: {
        embeddedBrokerSecurity: {
          mode: 'REQUIRED',
          accounts: [
            { username: 'director', password: 'director-secret', role: 'DIRECTOR' },
            { username: 'lane', password: 'lane-secret', role: 'LANE' },
          ],
        },
        directorCredentials: { username: 'director', password: 'director-secret' },
        directorId: 'director-b',
      },
      relayAthleteLifecycleMode: 'REQUIRED',
      spectatorClockProfile: '/profiles/node.json',
    });
  });

  it('defaults to open MQTT, advisory relay lifecycle and no spectator clock', () => {
    expect(readDirectorRuntimeOptions({ SAIKA_RELAY_ATHLETE_LIFECYCLE_MODE: 'strict' }, ['electron', '.'])).toEqual({
      mqtt: { embeddedBrokerSecurity: { mode: 'DISABLED' }, directorCredentials: undefined, directorId: undefined },
      relayAthleteLifecycleMode: 'ADVISORY',
      spectatorClockProfile: undefined,
    });
    expect(readDirectorRuntimeOptions({}, ['--spectator-clock=']).spectatorClockProfile).toBe('');
  });

  it('refuses incomplete MQTT security instead of weakening it', () => {
    expect(() => readDirectorRuntimeOptions({ SAIKA_MQTT_BROKER_AUTH_MODE: 'OPTIONAL' }, [])).toThrow(
      new Error('SAIKA_MQTT_BROKER_AUTH_MODE must be DISABLED or REQUIRED'),
    );
    expect(() => readDirectorRuntimeOptions({ SAIKA_MQTT_DIRECTOR_USERNAME: 'director' }, [])).toThrow(
      new Error('MQTT credentials require both SAIKA_MQTT_DIRECTOR_USERNAME and SAIKA_MQTT_DIRECTOR_PASSWORD'),
    );
    expect(() =>
      readDirectorRuntimeOptions({ SAIKA_MQTT_DIRECTOR_USERNAME: '', SAIKA_MQTT_DIRECTOR_PASSWORD: '' }, []),
    ).toThrow('MQTT credentials');
    expect(() =>
      readDirectorRuntimeOptions({ SAIKA_MQTT_DIRECTOR_USERNAME: 'director', SAIKA_MQTT_DIRECTOR_PASSWORD: '  ' }, []),
    ).toThrow('MQTT credentials');
    expect(
      readDirectorRuntimeOptions(
        { SAIKA_MQTT_DIRECTOR_USERNAME: 'director', SAIKA_MQTT_DIRECTOR_PASSWORD: ' keep spaces ' },
        [],
      ).mqtt.directorCredentials?.password,
    ).toBe(' keep spaces ');
  });
});
