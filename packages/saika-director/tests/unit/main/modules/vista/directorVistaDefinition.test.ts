// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { directorVistaDefinition } from '@/main/modules/vista/application/directorVistaDefinition';
import { VISTA_EVENT_CODES } from '@sasakiuri/saika-protocol/Vista';
import { targetFaceGeometry } from '@sasakiuri/saika-rules';

import { control, useDirectorVistaFixture } from '../../../../helpers/vista/directorVistaFixture';

/**
 * The Vista definitions Director sends, as displays receive and store them: their fingerprint and the SHA-256 of the
 * JSON bytes. Competition IDs do not enter a definition.
 */
const RELEASED_DEFINITIONS: Record<(typeof VISTA_EVENT_CODES)[number], { fingerprint: string; bytes: string }> = {
  AR60: {
    fingerprint: 'fda71c5e0bc74ccf0c1ddfe7ffa781e5e15feaa283ffe4decc1357157cce78b0',
    bytes: '412253d7a8dca119b8aa3857860979322f95acc2efafaade6f66cfde1f6b81a3',
  },
  AP60: {
    fingerprint: '0ff9c7884b4169de6253accaafb3161860c2a9b8c3bb4415a3fede2aa2568d07',
    bytes: 'ce786c21ee1d9da5c6882d7bdade531a78a4783fb357b8557fb230ad5a359880',
  },
  BR60S: {
    fingerprint: 'ef31e0dee058b2335272b0da53fb0abc9b2f7ffc2dc11dae6067554f7c6461de',
    bytes: '2586cbd80ffbebdaf7fda39e5557045beb21012cfaf689eec77c5557e54424f0',
  },
  BP60: {
    fingerprint: '2a790a8111b65afe120e6483bcdab8b23d6f49e6a7620c4e79505cba80be8ca2',
    bytes: '7cee6542dbd5f3c0ed52abae3e1a35f93406856ea038b4259b5261a55a895417',
  },
  AR60_FINAL: {
    fingerprint: '2b07b9180b5fc7a4d15c813653bb2c955c50d55d51a3992c419307ea30722d39',
    bytes: 'a2321b4f3ec4563436ff384a64d527738b03934a697c823dcd228a3c8a59b398',
  },
  AP60_FINAL: {
    fingerprint: 'ba876f94759041b5404d31d30e414a3ded1fa14db7bb4a8324ab5d3aff612622',
    bytes: 'b12f09fcc1377426e3878ced566bee04f431c8f6c6d07f215ebe125ca91e3c28',
  },
  BR60S_FINAL: {
    fingerprint: 'ba6b8b3d9db8313ba6638ba2375466a569f4a7a03f97d40564d5e787845e1285',
    bytes: '4d4b4f79405d2d4625548fa2fdf49c040fad5ff67915d9219edd4603a81dad36',
  },
  BP60_FINAL: {
    fingerprint: 'd0fd986eeb3dfda5f4cab66b8f6cca91ddf1ff0f3871e43924fc4df5beef7540',
    bytes: '1ea2e40e526e241e74466b107cd2a9348b157f76f66fc02247c8b5a83001f442',
  },
};

describe('Director Vista definitions', () => {
  const vista = useDirectorVistaFixture();

  it.each(VISTA_EVENT_CODES)('keeps the released definition bytes of %s', (eventCode) => {
    const definition = directorVistaDefinition(control(vista.registry, eventCode).competitions[0]!, vista.registry);
    const pinned = {
      fingerprint: definition.fingerprint,
      bytes: createHash('sha256').update(JSON.stringify(definition)).digest('hex'),
    };
    expect(pinned).toEqual(RELEASED_DEFINITIONS[eventCode]);
  });

  // The same face table gives Lane's drawing, Lane's scoring and both Vista sources their geometry.
  it.each([
    ['AR60', 'ISSF_AIR_RIFLE_10M_2026'],
    ['AR60_FINAL', 'ISSF_AIR_RIFLE_10M_2026'],
    ['AP60', 'ISSF_AIR_PISTOL_10M_2026'],
    ['AP60_FINAL', 'ISSF_AIR_PISTOL_10M_2026'],
    ['BR60S', 'JRSF_BEAM_RIFLE_10M'],
    ['BR60S_FINAL', 'JRSF_BEAM_RIFLE_10M'],
    ['BP60', 'JRSF_BEAM_PISTOL_10M'],
    ['BP60_FINAL', 'JRSF_BEAM_PISTOL_10M'],
  ] as const)('takes the target of %s from the shared face %s', (eventCode, profileId) => {
    const definition = directorVistaDefinition(control(vista.registry, eventCode).competitions[0]!, vista.registry);
    expect(definition.target).toEqual(targetFaceGeometry(profileId));
  });
});
