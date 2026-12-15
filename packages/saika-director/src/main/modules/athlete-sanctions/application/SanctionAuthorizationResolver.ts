import type { SigningIdentitySource } from '@/main/modules/official-signing';

import type { SanctionAuthorization, SanctionAuthorityBasis, SanctionOfficialRole } from '../domain/SanctionDecision';

export interface SanctionAuthorizationRequest {
  readonly authorityBasis: SanctionAuthorityBasis;
  readonly authorityReference: string;
  readonly officialName: string;
  readonly officialRole: SanctionOfficialRole;
}

/** Replaceable trust boundary between transport identity and sanction policy. */
export interface ISanctionAuthorizationResolver {
  resolve(request: SanctionAuthorizationRequest): SanctionAuthorization;
}

/** Explicit fallback for installations that have not enabled authenticated official sessions. */
export class ManualAttestationSanctionAuthorizationResolver implements ISanctionAuthorizationResolver {
  resolve(request: SanctionAuthorizationRequest): SanctionAuthorization {
    return {
      basis: request.authorityBasis,
      authorityReference: request.authorityReference,
      officialName: request.officialName,
      officialRole: request.officialRole,
      officialActorId: null,
      mode: 'MANUAL_ATTESTATION',
    };
  }
}

/**
 * Takes the authority from the signed-in operator, who must hold the official role; application access does not
 * itself confer Jury, equipment Jury or anti-doping authority. Without a session it uses the fallback, unless sign-in
 * is required. The operator and the sign-in requirement come from the same source as official signatures.
 */
export class SessionSanctionAuthorizationResolver implements ISanctionAuthorizationResolver {
  constructor(
    private readonly identities: Pick<SigningIdentitySource, 'currentActor' | 'authenticationRequired'>,
    private readonly fallback: ISanctionAuthorizationResolver,
  ) {}
  resolve(request: SanctionAuthorizationRequest): SanctionAuthorization {
    const actor = this.identities.currentActor();
    if (!actor) {
      if (this.identities.authenticationRequired()) throw new Error('An authenticated official session is required');
      return this.fallback.resolve(request);
    }
    if (!actor.roles?.includes(request.officialRole))
      throw new Error('This operator has not been assigned the required official role');
    return {
      basis: request.authorityBasis,
      authorityReference: request.authorityReference,
      officialName: actor.name,
      officialRole: request.officialRole,
      officialActorId: actor.id,
      mode: 'AUTHENTICATED_SESSION',
    };
  }
}
