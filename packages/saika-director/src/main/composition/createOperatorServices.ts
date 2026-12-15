// SPDX-License-Identifier: MIT
import {
  ISSF_2026_10M_RULE_PACKS,
  ISSF_2026_10M_MIXED_RULE_PACKS,
  ISSF_2026_25M_PISTOL_RULE_PACKS,
  ISSF_2026_50M_PISTOL_RULE_PACKS,
  ISSF_2026_50M_RIFLE_RULE_PACKS,
  JRSF_2026_RULE_PACKS,
} from '@sasakiuri/saika-rules';
import {
  ChampionshipSanctionScoringDecisionAdmissionPolicy,
  ManualAttestationSanctionAuthorizationResolver,
} from '@/main/modules/athlete-sanctions';
import { SqliteEventRepository } from '@/main/modules/championship/infra/SqliteEventRepository';
import { OfficialSigningPolicy } from '@/main/modules/official-signing';
import {
  directorOperatorAccess,
  OperatorAccessService,
  SessionSanctionAuthorizationResolver,
} from '@/main/modules/operator-access';
import { SqliteOperatorAccessStore } from '@/main/modules/operator-access/infra/SqliteOperatorAccessStore';
import { PublicationReviewPolicyService } from '@/main/modules/publication-review-policies';
import { SqliteProfilePublicationReview } from '@/main/modules/publication-review-policies/infra/SqliteProfilePublicationReview';
import { SqlitePublicationReviewPolicyRepository } from '@/main/modules/publication-review-policies/infra/SqlitePublicationReviewPolicyRepository';
import { activeChampionshipOfficials, isResultsBookCertifier } from '@/main/modules/results-books';
import { SqliteResultsBookRepository } from '@/main/modules/results-books/infra/SqliteResultsBookRepository';
import { readPublicationReviewSettings } from '@/main/modules/result-publication';
import type { ServiceRegistry } from '@/main/shared-infra/module/ModuleDefinition';
import type { CompetitionServices } from './createCompetitionServices';

type OperatorServicesDependencies = Pick<
  ServiceRegistry,
  'database' | 'competitionTypeRegistry' | 'appConfigService' | 'resultPublicationRepository'
> &
  Pick<CompetitionServices, 'finalResultDeclarationRepository'> & { appVersion: string };

/** Composes operator services from explicit dependencies. */
export function createOperatorServices({
  database,
  appVersion,
  competitionTypeRegistry,
  appConfigService,
  resultPublicationRepository,
  finalResultDeclarationRepository,
}: OperatorServicesDependencies) {
  const operatorAccessStore = new SqliteOperatorAccessStore(database);
  const operatorAccessService = new OperatorAccessService(operatorAccessStore, directorOperatorAccess);
  const officialSigningPolicy = new OfficialSigningPolicy({
    currentActor: () => {
      const actor = operatorAccessService.currentActor();
      return actor ? { id: actor.id, name: actor.name, roles: actor.officialRoles } : null;
    },
    authenticationRequired: () => operatorAccessStore.enabled(),
    findActiveAccount: (id) => operatorAccessService.signingAccounts().find((actor) => actor.id === id) ?? null,
  });
  const policyEvents = new SqliteEventRepository(database, competitionTypeRegistry);
  // A display name or a newly registered discipline does not extend existing publication coverage.
  const establishedEventCodes = new Set([
    'BR60S',
    'BP60',
    ...[
      ...ISSF_2026_10M_RULE_PACKS,
      ...ISSF_2026_10M_MIXED_RULE_PACKS,
      ...ISSF_2026_25M_PISTOL_RULE_PACKS,
      ...ISSF_2026_50M_PISTOL_RULE_PACKS,
      ...ISSF_2026_50M_RIFLE_RULE_PACKS,
      ...JRSF_2026_RULE_PACKS,
    ].map((p) => p.eventCode),
  ]);
  const appointments = new SqliteResultsBookRepository(database);
  const profileReview = new SqliteProfilePublicationReview(database, appVersion);
  const publicationReviewPolicies = new PublicationReviewPolicyService(
    new SqlitePublicationReviewPolicyRepository(database),
    () => readPublicationReviewSettings(appConfigService),
    (eventId, scope) => {
      const event = policyEvents.findById(eventId);
      if (!event || event.round.value !== (scope === 'FINAL' ? 'Final' : 'Qualification')) return false;
      return (
        !resultPublicationRepository.findByEvent(eventId, scope).some((entry) => entry.type === 'OFFICIAL_PUBLISHED') &&
        (scope !== 'FINAL' || finalResultDeclarationRepository.findByEvent(eventId) === null)
      );
    },
    officialSigningPolicy,
    undefined,
    {
      required: (id) => {
        const event = policyEvents.findById(id);
        if (!event) throw new Error(`Event ${id} not found`);
        return !establishedEventCodes.has(event.eventType.value);
      },
      certifierAppointment: (id, actorId) => {
        const event = policyEvents.findById(id);
        if (!event) return null;
        return (
          activeChampionshipOfficials(appointments.findOfficialEntries(event.championshipId.value)).find(
            (entry) => entry.officialActorId === actorId && isResultsBookCertifier(entry.role),
          )?.id ?? null
        );
      },
      inspect: (id, scope, fileId) => {
        const event = policyEvents.findById(id);
        if (!event) throw new Error(`Event ${id} not found`);
        return profileReview.inspect(event, scope, fileId);
      },
    },
  );
  const sanctionAuthorizationResolver = new SessionSanctionAuthorizationResolver(
    () => operatorAccessService.currentActor(),
    () => operatorAccessStore.enabled(),
    new ManualAttestationSanctionAuthorizationResolver(),
  );
  const scoringDecisionAdmissionPolicy = new ChampionshipSanctionScoringDecisionAdmissionPolicy();

  return {
    operatorAccessStore,
    operatorAccessService,
    officialSigningPolicy,
    policyEvents,
    publicationReviewPolicies,
    sanctionAuthorizationResolver,
    scoringDecisionAdmissionPolicy,
  };
}

export type OperatorServices = ReturnType<typeof createOperatorServices>;
