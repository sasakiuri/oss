// SPDX-License-Identifier: MIT
import type { RulePackRegistry } from '@sasakiuri/saika-rules';
import { BackupCaptureReadinessService } from '@/main/modules/backup-capture-readiness';
import { SqliteBackupCaptureReadinessSettingsRepository } from '@/main/modules/backup-capture-readiness/infra/SqliteBackupCaptureReadinessSettingsRepository';
import { EstBackupResultCheckService } from '@/main/modules/est-backup-verification';
import { EstInspectionStartService } from '@/main/modules/est-championship-inspections';
import { SqliteEstChampionshipInspectionRepository } from '@/main/modules/est-championship-inspections/infra/SqliteEstChampionshipInspectionRepository';
import { SqliteEstInspectionStartSettingsRepository } from '@/main/modules/est-championship-inspections/infra/SqliteEstInspectionStartSettingsRepository';
import { FinalRecoveryPublicationBlocker } from '@/main/modules/final-recoveries';
import { IncidentReportPublicationBlocker } from '@/main/modules/incident-reports';
import { IrregularShotPublicationBlocker } from '@/main/modules/irregular-shot-cases';
import { ObservationReviewPublicationBlocker } from '@/main/modules/observation-reviews';
import { EquipmentControlPublicationBlocker } from '@/main/modules/post-competition-equipment-control';
import { SqlitePostCompetitionEquipmentCheckRepository } from '@/main/modules/post-competition-equipment-control/infra/SqlitePostCompetitionEquipmentCheckRepository';
import { StoredEquipmentControlPublicationSource } from '@/main/modules/post-competition-equipment-control/infra/StoredEquipmentControlPublicationSource';
import { ProtestPublicationBlocker } from '@/main/modules/protests';
import { PolicyBoundVerificationSource } from '@/main/modules/publication-review-policies';
import { QualificationMalfunctionPublicationBlocker } from '@/main/modules/qualification-malfunctions';
import { RelayReadinessService } from '@/main/modules/relay-readiness';
import { SqliteRelayReadinessRepository } from '@/main/modules/relay-readiness/infra/SqliteRelayReadinessRepository';
import { SqliteRelayStartSettingsRepository } from '@/main/modules/relay-readiness/infra/SqliteRelayStartSettingsRepository';
import {
  FinalResultDeclarationService,
  GuardedResultPublicationReadiness,
  OptionalResultPublicationBlocker,
  ResultBoardSnapshotService,
  ResultListStateReader,
  ResultPublicationService,
} from '@/main/modules/result-publication';
import { RulePackResultPublicationPolicyResolver } from '@/main/modules/result-publication/infra/RulePackResultPublicationPolicyResolver';
import { VerifiedResultPublicationReadiness } from '@/main/modules/result-publication/infra/VerifiedResultPublicationReadiness';
import { ResultVerificationService, ResultVerificationSourceRegistry } from '@/main/modules/result-verification';
import { QualificationResultVerificationSource } from '@/main/modules/result-verification/infra/QualificationResultVerificationSource';
import {
  ChampionshipOfficials,
  QualificationTeamRecordCandidateSource,
  RecordClaimService,
  ResultsBookDistributionRegister,
  ResultsBookEditionService,
  ResultsBookSource,
  ResultsBookWorkspace,
} from '@/main/modules/results-books';
import { ElectronResultsBookDocumentExporter } from '@/main/modules/results-books/infra/ElectronResultsBookDocumentExporter';
import { SqliteBookAwardReviewRecords } from '@/main/modules/results-books/infra/SqliteBookAwardReviewRecords';
import { SqliteRecordClaimRepository } from '@/main/modules/results-books/infra/SqliteRecordClaimRepository';
import { SqliteResultsBookEditionRepository } from '@/main/modules/results-books/infra/SqliteResultsBookEditionRepository';
import { SqliteResultsBookDistributionRepository } from '@/main/modules/results-books/infra/SqliteResultsBookDistributionRepository';
import { ResultWorkflowOfficialRevisionSource } from '@/main/modules/results-books/infra/ResultWorkflowOfficialRevisionSource';
import { VerifiedResultsBookResultSnapshotSource } from '@/main/modules/results-books/infra/VerifiedResultsBookResultSnapshotSource';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import { CompetitionStartReadiness } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import type { BackupServices } from './createBackupServices';
import type { CompetitionServices } from './createCompetitionServices';
import type { EvidenceServices } from './createEvidenceServices';
import type { ScoringServices } from './createScoringServices';
import type { OperatorServices } from './createOperatorServices';

type PublicationServicesDependencies = {
  bookPublicationChanged: (championshipId: string, bookId: string) => void;
  rulePackRegistry: RulePackRegistry;
} & Pick<ServiceRegistry, 'database'> &
  Pick<
    ScoringServices,
    | 'qualificationResultsReader'
    | 'observationReviewService'
    | 'teamResultsService'
    | 'appliedScoreCorrections'
    | 'participantRosterRequests'
  > &
  Pick<
    BackupServices,
    | 'finalVerificationSource'
    | 'estBackupVerificationService'
    | 'estBackupCaptureService'
    | 'estBackupVerificationRepository'
  > &
  Pick<OperatorServices, 'publicationReviewPolicyService' | 'officialSigningPolicy'> &
  Pick<
    CompetitionServices,
    | 'resultVerificationRepository'
    | 'irregularShotCaseRepository'
    | 'rangeIncidentReportRepository'
    | 'scoringDecisionRepository'
    | 'resultPublicationRepository'
    | 'athleteSanctionRepository'
    | 'athleteEntryReferenceSource'
    | 'finalResultDeclarationRepository'
    | 'eventRepository'
    | 'eventDefinitionReader'
    | 'championshipRecordReader'
    | 'startListScheduleReader'
    | 'eventResultRows'
    | 'resultCompetitionScope'
    | 'protestRepository'
    | 'qualificationMalfunctionRepository'
    | 'finalRecoveryRepository'
    | 'championshipOfficialLedger'
  > &
  Pick<EvidenceServices, 'archiveFileGateway'>;

/** Composes publication services from explicit dependencies. */
export function createPublicationServices({
  bookPublicationChanged,
  resultVerificationRepository,
  qualificationResultsReader,
  estBackupVerificationService,
  finalVerificationSource,
  publicationReviewPolicyService: publicationReviewPolicies,
  officialSigningPolicy,
  database,
  estBackupCaptureService,
  estBackupVerificationRepository,
  eventRepository: policyEvents,
  eventDefinitionReader,
  championshipRecordReader,
  startListScheduleReader,
  eventResultRows,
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
  resultCompetitionScope,
  protestRepository,
  qualificationMalfunctionRepository,
  finalRecoveryRepository,
  championshipOfficialLedger,
  appliedScoreCorrections,
  participantRosterRequests,
}: PublicationServicesDependencies) {
  const resultVerificationService = new ResultVerificationService(
    resultVerificationRepository,
    new ResultVerificationSourceRegistry(
      [
        new QualificationResultVerificationSource(
          eventDefinitionReader,
          qualificationResultsReader,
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
    estBackupVerificationRepository,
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
  const backupCaptureReadinessService = new BackupCaptureReadinessService(
    new SqliteBackupCaptureReadinessSettingsRepository(database),
    (eventId) => estBackupCaptureService.status(eventId),
    (eventId) => policyEvents.findById(eventId) !== null,
  );
  const competitionStartReadiness = new CompetitionStartReadiness([
    relayReadinessService,
    estInspectionStartService,
    backupCaptureReadinessService,
  ]);
  const verifiedResultPublicationReadiness = new VerifiedResultPublicationReadiness(
    resultVerificationService,
    (id, scope) => publicationReviewPolicies.profileIssue(id, scope),
  );
  const publicationHolds = new GuardedResultPublicationReadiness(verifiedResultPublicationReadiness, [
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
      new ProtestPublicationBlocker(protestRepository, (eventId, resultScope) =>
        resultCompetitionScope.competitionIds(eventId, resultScope),
      ),
      (eventId, scope) => publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireProtestCasesComplete,
    ),
    new IrregularShotPublicationBlocker(
      irregularShotCaseRepository,
      rangeIncidentReportRepository,
      scoringDecisionRepository,
    ),
    new QualificationMalfunctionPublicationBlocker(qualificationMalfunctionRepository),
    new OptionalResultPublicationBlocker(
      new IncidentReportPublicationBlocker(rangeIncidentReportRepository, scoringDecisionRepository),
      (eventId, scope) => publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireIncidentReports,
    ),
    new OptionalResultPublicationBlocker(
      new FinalRecoveryPublicationBlocker(finalRecoveryRepository, (eventId) =>
        resultCompetitionScope.competitionIds(eventId, 'FINAL'),
      ),
      (eventId, scope) =>
        publicationReviewPolicies.get(eventId, scope).effectiveSettings.requireFinalRecoveriesComplete,
    ),
  ]);
  // Every reader of the current result list reads its verification, readiness and holds once.
  const resultListStates = new ResultListStateReader(
    verifiedResultPublicationReadiness,
    publicationHolds,
    <T>(read: () => T): T => database.transaction(read)(),
  );
  const resultsBookResultSnapshots = new VerifiedResultsBookResultSnapshotSource(
    resultListStates,
    new ResultWorkflowOfficialRevisionSource(resultPublicationRepository, finalResultDeclarationRepository),
  );
  const resultsBookSource = new ResultsBookSource(
    championshipRecordReader,
    startListScheduleReader,
    eventResultRows,
    resultsBookResultSnapshots,
    [
      new QualificationTeamRecordCandidateSource(
        championshipRecordReader,
        teamResultsService,
        resultsBookResultSnapshots,
      ),
    ],
  );
  const championshipOfficials = new ChampionshipOfficials(championshipOfficialLedger, officialSigningPolicy);
  const resultsBookEditionRepository = new SqliteResultsBookEditionRepository(database);
  const recordClaimService = new RecordClaimService(
    new SqliteRecordClaimRepository(database),
    championshipOfficials,
    resultsBookSource,
  );
  const resultsBookEditionService = new ResultsBookEditionService(
    resultsBookEditionRepository,
    championshipOfficials,
    recordClaimService,
    resultsBookSource,
    archiveFileGateway,
    new ElectronResultsBookDocumentExporter(),
    officialSigningPolicy,
    bookPublicationChanged,
  );
  const resultsBookDistributionRegister = new ResultsBookDistributionRegister(
    new SqliteResultsBookDistributionRepository(database),
    new SqliteBookAwardReviewRecords(database, appliedScoreCorrections, participantRosterRequests),
    resultsBookEditionRepository,
    officialSigningPolicy,
    bookPublicationChanged,
  );
  const resultsBookWorkspace = new ResultsBookWorkspace(
    championshipOfficials,
    recordClaimService,
    resultsBookEditionRepository,
    resultsBookSource,
  );
  const finalResultDeclarationService = new FinalResultDeclarationService(
    finalResultDeclarationRepository,
    resultListStates,
  );
  const resultPublicationPolicyResolver = new RulePackResultPublicationPolicyResolver(
    eventDefinitionReader,
    rulePackRegistry,
    // Local/JRSF definitions can keep their existing operation until they get a Rule Pack.
    { scoreProtestWindowMs: 10 * 60 * 1000 },
  );
  const resultPublicationService = new ResultPublicationService(
    resultPublicationRepository,
    resultListStates,
    resultPublicationPolicyResolver,
    officialSigningPolicy,
  );
  const resultBoardSnapshotService = new ResultBoardSnapshotService(
    resultListStates,
    resultPublicationService,
    finalResultDeclarationService,
  );

  return {
    resultVerificationService,
    estBackupResultCheckService,
    relayReadinessService,
    estInspectionStartService,
    backupCaptureReadinessService,
    competitionStartReadiness,
    championshipOfficials,
    recordClaimService,
    resultsBookEditionService,
    resultsBookDistributionRegister,
    resultsBookWorkspace,
    finalResultDeclarationService,
    resultPublicationService,
    resultBoardSnapshotService,
  };
}

export type PublicationServices = ReturnType<typeof createPublicationServices>;
