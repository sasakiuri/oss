// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { VISTA_EVENT_CODES } from '@sasakiuri/saika-protocol/Vista';
import { getDefaultTargetScoringProfile, targetFaceGeometry } from '@sasakiuri/saika-rules';
import { describe, expect, it, vi } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { ALL_COMPETITION_TYPES } from '@/main/modules/competition/domain/competitionTypes';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Session } from '@/main/modules/session/domain/Session';
import { laneVistaDefinition } from '@/main/modules/vista/application/LaneVistaProjection';
import type { Discipline as DisciplineValue } from '@/shared/ipc/contracts';

/**
 * Vista definition fingerprints released with Lane. A spectator compares them across sources, so the
 * canonical JSON behind them must keep producing the same bytes.
 */
const RELEASED_FINGERPRINTS: Record<(typeof VISTA_EVENT_CODES)[number], string> = {
  AR60: 'a5eb4f63dccdf9f083a8a37c386445d7725ac16f32f0361d273766c833b3b93c',
  AP60: '43bacaad43f9e396af05ac9e056cac0ce4823a622d001691df24b03597066aca',
  BR60S: 'f5c141660e527fb2f07aba31bcc94eee473f39626d36fb88fceadd15e47b530d',
  BP60: '9e29db910fa12458f1bc3eea63155e7c6156954e90f260f81ef57491bed60e02',
  AR60_FINAL: 'cf7d9714946f3c72f5c80714264b5428e9720124d6138ea805ca22dc828ae7bc',
  AP60_FINAL: '90ca0de36da104d34faad39fd27cdeb8c6afa4046f80299b564bdeed5f173e78',
  BR60S_FINAL: '985e9053ccfd598ff845c784038b482afb45e1df5b66c8407b604aa620544f85',
  BP60_FINAL: '00970efeb28a2e8d57f50cda784389ab8ea5e695527a1aa784fb80deb570da12',
};

/** SHA-256 of the JSON bytes of each definition as Lane sends it and displays store it. */
const RELEASED_DEFINITION_BYTES: Record<(typeof VISTA_EVENT_CODES)[number], string> = {
  AR60: '4bf8c9dab184d9bb7a961b2b877e98f5fd742d3d3cdb2d7afa001908104b8b36',
  AP60: 'f260c9429afc786b47f333c32505a1e444f10cedfc1b3853d9271fbd06f66745',
  BR60S: '3cf67ae08c03b37e1860e7cab9a8ce51ea585589872258ae442a76572c558b7a',
  BP60: '0a605ea702c1184a199c3c5980f1fb95f6f7da1f2918689d0959a0591277c94e',
  AR60_FINAL: '883bc88a48cfd31ce4985fa61476789fb29f6ee0712d974a24f1608f3376e306',
  AP60_FINAL: '22cbdb4c5c84f851db5776ca1da6f3dc56b81d5a4af69887ea510a92b212ab79',
  BR60S_FINAL: '3f4b214d74caac602b80a962102fc411ba6659c8dd0b5b39b0a4a72faf041790',
  BP60_FINAL: '0c7b4a3d4cc3523a6daf326a0be69050bcfecd85ba67a4f1b85cd55a686b9bcb',
};

function definitionFor(eventCode: string) {
  const standard = ALL_COMPETITION_TYPES.find((candidate) => candidate.id === eventCode)!;
  const session = Session.create(Discipline.fromValue(standard.discipline));
  return laneVistaDefinition(CompetitionState.create('competition', session.id, standard.config), session);
}

describe('Lane Vista definition fingerprints', () => {
  it.each(VISTA_EVENT_CODES)('keeps the released fingerprint of %s', (eventCode) => {
    expect(definitionFor(eventCode)?.fingerprint).toBe(RELEASED_FINGERPRINTS[eventCode]);
  });

  it.each(VISTA_EVENT_CODES)('keeps the released definition bytes of %s', (eventCode) => {
    const bytes = createHash('sha256')
      .update(JSON.stringify(definitionFor(eventCode)))
      .digest('hex');
    expect(bytes).toBe(RELEASED_DEFINITION_BYTES[eventCode]);
  });

  it.each(VISTA_EVENT_CODES)('keeps the released fingerprint of %s under any locale collation', (eventCode) => {
    const compare = String.prototype.localeCompare;
    // A collation that orders every pair the other way round stands in for any locale that reorders keys.
    const reversed = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (
      this: string,
      that: string,
    ) {
      return -compare.call(this, that);
    });
    try {
      expect('a'.localeCompare('b')).toBeGreaterThan(0);
      expect(definitionFor(eventCode)?.fingerprint).toBe(RELEASED_FINGERPRINTS[eventCode]);
    } finally {
      reversed.mockRestore();
    }
  });

  // The same face table gives Lane's drawing, Lane's scoring and both Vista sources their geometry.
  it.each(VISTA_EVENT_CODES)('takes the target of %s from the shared target face table', (eventCode) => {
    const discipline = ALL_COMPETITION_TYPES.find((candidate) => candidate.id === eventCode)!
      .discipline as DisciplineValue;
    expect(definitionFor(eventCode)?.target).toEqual(targetFaceGeometry(getDefaultTargetScoringProfile(discipline).id));
  });

  it('accepts omitted optional fields but never a modified round with the same name', () => {
    const standard = ALL_COMPETITION_TYPES.find((candidate) => candidate.id === 'BR60S')!;
    const session = Session.create(Discipline.fromValue(standard.discipline));
    const config = { ...structuredClone(standard.config), timedTarget: undefined };
    const stored = CompetitionState.create('stored', session.id, config);
    expect(laneVistaDefinition(stored, session)).toEqual(definitionFor(standard.id));
    const custom = CompetitionState.create('custom', session.id, { ...config, shotsPerSeries: 7 });
    expect(laneVistaDefinition(custom, session)).toBeNull();
  });

  it('publishes no definition for a standard event outside the supported list', () => {
    const unsupported = ALL_COMPETITION_TYPES.find(
      (candidate) => !(VISTA_EVENT_CODES as readonly string[]).includes(candidate.id),
    )!;
    expect(definitionFor(unsupported.id)).toBeNull();
  });
});
