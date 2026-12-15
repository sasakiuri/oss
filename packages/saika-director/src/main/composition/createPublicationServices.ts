// SPDX-License-Identifier: MIT
import { BackupCaptureReadinessService } from '@/main/modules/backup-capture-readiness';
import { SqliteBackupCaptureReadinessSettingsRepository } from '@/main/modules/backup-capture-readiness/infra/SqliteBackupCaptureReadinessSettingsRepository';
import { EstBackupResultCheckService } from '@/main/modules/est-backup-verification';
import { SqliteEstBackupVerificationRepository } from '@/main/modules/est-backup-verification/infra/SqliteEstBackupVerificationRepository';
import { EstInspectionStartService } from '@/main/modules/est-championship-inspections';
import { SqliteEstChampionshipInspectionRepository } from '@/main/modules/est-championship-inspections/infra/SqliteEstChampionshipInspectionRepository';
import { SqliteEstInspectionStartSettingsRepository } from '@/main/modules/est-championship-inspections/infra/SqliteEstInspectionStartSettingsRepository';
import { FinalRecoveryPublicationBlocker } from '@/main/modules/final-recoveries';
import { SqliteFinalRecoveryRepository } from '@/main/modules/final-recoveries/infra/SqliteFinalRecoveryRepository';
import { IncidentReportPublicationBlocker } from '@/main/modules/incident-reports';
import { IrregularShotPublicationBlocker } from '@/main/modules/irregular-shot-cases';
import { ObservationReviewPublicationBlocker } from '@/main/modules/observation-reviews';
import { EquipmentControlPublicationBlocker } from '@/main/modules/post-competition-equipment-control';
import { SqlitePostCompetitionEquipmentCheckRepository } from '@/main/modules/post-competition-equipment-control/infra/SqlitePostCompetitionEquipmentCheckRepository';
import { StoredEquipmentControlPublicationSource } from '@/main/modules/post-competition-equipment-control/infra/StoredEquipmentControlPublicationSource';
import { ProtestPublicationBlocker } from '@/main/modules/protests';
import { SqliteProtestRepository } from '@/main/modules/protests/infra/SqliteProtestRepository';
import { SqliteResultCompetitionScope } from '@/main/modules/results/infra/SqliteResultCompetitionScope';
import { PolicyBoundVerificationSource } from '@/main/modules/publication-review-policies';
import { QualificationMalfunctionPublicationBlocker } from '@/main/modules/qualification-malfunctions';
import { SqliteQualificationMalfunctionRepository } from '@/main/modules/qualification-malfunctions/infra/SqliteQualificationMalfunctionRepository';
import { RelayReadinessService } from '@/main/modules/relay-readiness';
import { SqliteRelayReadinessRepository } from '@/main/modules/relay-readiness/infra/SqliteRelayReadinessRepository';
import { SqliteRelayStartSettingsRepository } from '@/main/modules/relay-readiness/infra/SqliteRelayStartSettingsRepository';
import {
  FinalResultDeclarationService,
  GuardedResultPublicationReadiness,
  OptionalResultPublicationBlocker,
} from '@/main/modules/result-publication';
import { RulePackResultPublicationPolicyResolver } from '@/main/modules/result-publication/infra/RulePackResultPublicationPolicyResolver';
import { VerifiedResultPublicationReadiness } from '@/main/modules/result-publication/infra/VerifiedResultPublicationReadiness';
import { ResultVerificationService, ResultVerificationSourceRegistry } from '@/main/modules/result-verification';
import { QualificationResultVerificationSource } from '@/main/modules/result-verification/infra/QualificationResultVerificationSource';
import { ResultsBookService } from '@/main/modules/results-books';
import { ElectronResultsBookDocumentExporter } from '@/main/modules/results-books/infra/ElectronResultsBookDocumentExporter';
import { QualificationTeamRecordCandidateSource } from '@/main/modules/results-books/infra/QualificationTeamRecordCandidateSource';
import { ResultWorkflowOfficialRevisionSource } from '@/main/modules/results-books/infra/ResultWorkflowOfficialRevisionSource';
import { SqliteResultsBookRepository } from '@/main/modules/results-books/infra/SqliteResultsBookRepository';
import { SqliteResultsBookSource } from '@/main/modules/results-books/infra/SqliteResultsBookSource';
import { VerifiedResultsBookResultSnapshotSource } from '@/main/modules/results-books/infra/VerifiedResultsBookResultSnapshotSource';
import type { ServiceRegistry } from '@/main/shared-infra/module/ModuleDefinition';
import { CompetitionStartReadiness } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import type { BackupServices } from './createBackupServices';
import type { CompetitionServices } from './createCompetitionServices';
import type { EvidenceServices } from './createEvidenceServices';
import type { OperatorServices } from './createOperatorServices';

type PublicationServicesDependencies = {
  bookPublicationChanged: (championshipId: string, bookId: string) => void;
} & Pick<
  ServiceRegistry,
  | 'resultVerificationRepository'
  | 'queryBus'
  | 'qualificationResultsReader'
  | 'competitionTypeRegistry'
  | 'estBackupVerificationService'
  | 'database'
  | 'estBackupCaptureService'
  | 'observationReviewService'
  | 'irregularShotCaseRepository'
  | 'rangeIncidentReportRepository'
  | 'scoringDecisionRepository'
  | 'resultPublicationRepository'
  | 'teamResultsService'
  | 'rulePackRegistry'
> &
  Pick<BackupServices, 'finalVerificationSource'> &
  Pick<OperatorServices, 'publicationReviewPolicies' | 'officialSigningPolicy' | 'policyEvents'> &
  Pick<
    CompetitionServices,
    'athleteSanctionRepository' | 'athleteEntryReferenceSource' | 'finalResultDeclarationRepository'
  > &
  Pick<EvidenceServices, 'archiveFileGateway'>;

/** Composes publication services from explicit dependencies. */
export function createPublicationServices({
  bookPublicationChanged,
  resultVerificationRepository,
  queryBus,
  qualificationResultsReader,
  competitionTypeRegistry,
  estBackupVerificationService,
  finalVerificationSource,
  publicationReviewPolicies,
  officialSigningPolicy,
  database,
  estBackupCaptureService,
  policyEvents,
  observationReviewService,
  athleteSanctionRepository,
  athleteEntryReferenceSource,
  irregularShotCaseRepository,
  rangeIncidentReportRepository,
  scoringDecisionRepository,
  resultPublicationRepository,
  finalResultDeclarationRepository,
  teamResultsService,
  archiveFileGateway,
  rulePackRegistry,
}: PublicationServicesDependencies) {
  const resultCompetitionScope = new SqliteResultCompetitionScope(database);
  const resultVerificationService = new ResultVerificationService(
    resultVerificationRepository,
    new ResultVerificationSourceRegistry(
      [
        new QualificationResultVerificationSource(
          queryBus,
          qualificationResultsReader,
          competitionTypeRegistry,
          estBackupVerificationService,
        ),
        finalVerificationSource,
      ].map(
        (source) =>
          new PolicyBoundVerificationSource(source, (eventId, scope) =>
            publicationReviewPolicies.approvalRevision(eventId, scope),
          ),
      ),
    ),
    officialSigningPolicy,
  );
  const estBackupResultCheckService = new EstBackupResultCheckService(
    new SqliteEstBackupVerificationRepository(database),
    resultVerificationService,
  );
  const relayReadinessService = new RelayReadinessService(
    new SqliteRelayReadinessRepository(database),
    new SqliteRelayStartSettingsRepository(database),
  );
  const estInspectionStartService = new EstInspectionStartService(
    new SqliteEstInspectionStartSettingsRepository(database),
    new SqliteEstChampionshipInspectionRepository(database),
  );
  const backupCaptureReadiness = new BackupCaptureReadinessService(
    new SqliteBackupCaptureReadinessSettingsRepository(database),
    (eventId) => estBackupCaptureService.status(eventId),
    (eventId) => policyEvents.findById(eventId) !== null,
  );
  const competitionStartReadiness = new CompetitionStartReadiness([
    relayReadinessService,
    estInspectionStartService,
    backupCaptureReadiness,
  ]);
  const verifiedResultPublicationReadiness = new VerifiedResultPublicationReadiness(
    resultVerificationService,
    (id, scope) => publicationReviewPolicies.profileIssue(id, scope),
  );
  const resultPublicationReadiness = new GuardedResultPublicationReadiness(verifiedResultPublicationReadiness, [
    new ObservationReviewPublicationBlocker(
      observationReviewService,
      (eventId, scope) => publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireObservationReviews,
    ),
    new OptionalResultPublicationBlocker(
      new EquipmentControlPublicationBlocker(
        new StoredEquipmentControlPublicationSource(
          new SqlitePostCompetitionEquipmentCheckRepository(database),
          athleteSanctionRepository,
          athleteEntryReferenceSource,
        ),
      ),
      (eventId, scope) =>
        publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireEquipmentChecksComplete,
    ),
    new OptionalResultPublicationBlocker(
      new ProtestPublicationBlocker(new SqliteProtestRepository(database), (eventId, resultScope) =>
        resultCompetitionScope.competitionIds(eventId, resultScope),
      ),
      (eventId, scope) => publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireProtestCasesComplete,
    ),
    new IrregularShotPublicationBlocker(
      irregularShotCaseRepository,
      rangeIncidentReportRepository,
      scoringDecisionRepository,
    ),
    new QualificationMalfunctionPublicationBlocker(new SqliteQualificationMalfunctionRepository(database)),
    new OptionalResultPublicationBlocker(
      new IncidentReportPublicationBlocker(rangeIncidentReportRepository, scoringDecisionRepository),
      (eventId, scope) => publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireIncidentReports,
    ),
    new OptionalResultPublicationBlocker(
      new FinalRecoveryPublicationBlocker(new SqliteFinalRecoveryRepository(database), (eventId) =>
        resultCompetitionScope.competitionIds(eventId, 'FINAL'),
      ),
      (eventId, scope) =>
        publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireFinalRecoveriesComplete,
    ),
  ]);
  const resultsBookResultSnapshots = new VerifiedResultsBookResultSnapshotSource(
    resultVerificationService,
    new ResultWorkflowOfficialRevisionSource(resultPublicationRepository, finalResultDeclarationRepository),
    resultPublicationReadiness,
  );
  const resultsBookService = new ResultsBookService(
    new SqliteResultsBookRepository(database),
    new SqliteResultsBookSource(database, resultsBookResultSnapshots, [
      new QualificationTeamRecordCandidateSource(database, teamResultsService, resultsBookResultSnapshots),
    ]),
    archiveFileGateway,
    undefined,
    new ElectronResultsBookDocumentExporter(),
    officialSigningPolicy,
    bookPublicationChanged,
  );
  const finalResultDeclarationService = new FinalResultDeclarationService(
    finalResultDeclarationRepository,
    resultPublicationReadiness,
  );
  const resultPublicationPolicyResolver = new RulePackResultPublicationPolicyResolver(
    queryBus,
    competitionTypeRegistry,
    rulePackRegistry,
    // Local/JRSF definitions can keep their existing operation until they get a Rule Pack.
    { scoreProtestWindowMs: 10 * 60 * 1000 },
  );

  return {
    resultVerificationService,
    estBackupResultCheckService,
    relayReadinessService,
    estInspectionStartService,
    backupCaptureReadiness,
    competitionStartReadiness,
    resultPublicationReadiness,
    resultsBookService,
    finalResultDeclarationService,
    resultPublicationPolicyResolver,
  };
}

export type PublicationServices = ReturnType<typeof createPublicationServices>;
