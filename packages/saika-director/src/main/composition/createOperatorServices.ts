// SPDX-License-Identifier: MIT
import {
  ChampionshipSanctionScoringDecisionAdmissionPolicy,
  ManualAttestationSanctionAuthorizationResolver,
  SessionSanctionAuthorizationResolver,
} from '@/main/modules/athlete-sanctions';
import { OfficialSigningPolicy, type SigningIdentitySource } from '@/main/modules/official-signing';
import { directorOperatorAccess, OperatorAccessService } from '@/main/modules/operator-access';
import { SqliteOperatorAccessStore } from '@/main/modules/operator-access/infra/SqliteOperatorAccessStore';
import {
  EventProfileReviewRules,
  ProfilePublicationReview,
  PublicationReviewPolicyEditability,
  PublicationReviewPolicyService,
} from '@/main/modules/publication-review-policies';
import { SqliteProfileReviewCaseClosures } from '@/main/modules/publication-review-policies/infra/SqliteProfileReviewCaseClosures';
import { SqlitePublicationReviewPolicyRepository } from '@/main/modules/publication-review-policies/infra/SqlitePublicationReviewPolicyRepository';
import { readPublicationReviewSettings } from '@/main/modules/result-publication';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import type { CompetitionServices } from './createCompetitionServices';

type OperatorServicesDependencies = Pick<ServiceRegistry, 'database' | 'appConfigService'> &
  Pick<
    CompetitionServices,
    | 'eventRepository'
    | 'resultPublicationRepository'
    | 'finalResultDeclarationRepository'
    | 'championshipOfficialLedger'
    | 'eventEvidenceOriginals'
  > & { appVersion: string };

/** Composes operator services from explicit dependencies. */
export function createOperatorServices({
  database,
  appVersion,
  appConfigService,
  eventRepository: policyEvents,
  resultPublicationRepository,
  finalResultDeclarationRepository,
  championshipOfficialLedger,
  eventEvidenceOriginals,
}: OperatorServicesDependencies) {
  const operatorAccessStore = new SqliteOperatorAccessStore(database);
  const operatorAccessService = new OperatorAccessService(operatorAccessStore, directorOperatorAccess);
  const signingIdentities: SigningIdentitySource = {
    currentActor: () => {
      const actor = operatorAccessService.currentActor();
      return actor ? { id: actor.id, name: actor.name, roles: actor.officialRoles } : null;
    },
    authenticationRequired: () => operatorAccessStore.enabled(),
    findActiveAccount: (id) => operatorAccessService.signingAccounts().find((actor) => actor.id === id) ?? null,
  };
  const officialSigningPolicy = new OfficialSigningPolicy(signingIdentities);
  const editability = new PublicationReviewPolicyEditability(
    policyEvents,
    resultPublicationRepository,
    finalResultDeclarationRepository,
  );
  const publicationReviewPolicyService = new PublicationReviewPolicyService(
    new SqlitePublicationReviewPolicyRepository(database),
    () => readPublicationReviewSettings(appConfigService),
    (eventId, scope) => editability.canEdit(eventId, scope),
    officialSigningPolicy,
    new EventProfileReviewRules(
      policyEvents,
      championshipOfficialLedger,
      new ProfilePublicationReview(eventEvidenceOriginals, new SqliteProfileReviewCaseClosures(database), appVersion),
    ),
  );
  const sanctionAuthorizationResolver = new SessionSanctionAuthorizationResolver(
    signingIdentities,
    new ManualAttestationSanctionAuthorizationResolver(),
  );
  const scoringDecisionAdmissionPolicy = new ChampionshipSanctionScoringDecisionAdmissionPolicy();

  return {
    operatorAccessStore,
    operatorAccessService,
    officialSigningPolicy,
    publicationReviewPolicyService,
    sanctionAuthorizationResolver,
    scoringDecisionAdmissionPolicy,
  };
}

export type OperatorServices = ReturnType<typeof createOperatorServices>;
