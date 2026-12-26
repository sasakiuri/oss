// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  ManualAttestationSanctionAuthorizationResolver,
  SessionSanctionAuthorizationResolver,
} from '@/main/modules/athlete-sanctions';
import type { SigningActor } from '@/main/modules/official-signing';

const request = {
  authorityBasis: 'JURY_MAJORITY' as const,
  authorityReference: 'Jury decision 1',
  officialName: 'Entered name',
  officialRole: 'JURY_MEMBER' as const,
};
const resolver = (actor: SigningActor | null, required = false) =>
  new SessionSanctionAuthorizationResolver(
    { currentActor: () => actor, authenticationRequired: () => required },
    new ManualAttestationSanctionAuthorizationResolver(),
  );

describe('SessionSanctionAuthorizationResolver', () => {
  it('records the signed-in official who holds the role instead of the entered name', () => {
    expect(resolver({ id: 'jury-a', name: 'Jury A', roles: ['JURY_MEMBER'] }).resolve(request)).toEqual({
      basis: 'JURY_MAJORITY',
      authorityReference: 'Jury decision 1',
      officialName: 'Jury A',
      officialRole: 'JURY_MEMBER',
      officialActorId: 'jury-a',
      mode: 'AUTHENTICATED_SESSION',
    });
  });

  it('refuses a signed-in operator without the official role', () => {
    for (const roles of [undefined, ['TECHNICAL_DELEGATE']])
      expect(() => resolver({ id: 'operator', name: 'Operator', roles }).resolve(request)).toThrow(
        'This operator has not been assigned the required official role',
      );
  });

  it('records a manual attestation without a session unless sign-in is required', () => {
    expect(resolver(null).resolve(request)).toEqual({
      basis: 'JURY_MAJORITY',
      authorityReference: 'Jury decision 1',
      officialName: 'Entered name',
      officialRole: 'JURY_MEMBER',
      officialActorId: null,
      mode: 'MANUAL_ATTESTATION',
    });
    expect(() => resolver(null, true).resolve(request)).toThrow('An authenticated official session is required');
  });
});
