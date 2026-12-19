/**
 * Each module receives only the ServiceRegistry entries listed in its deps array. Composition builds the registry
 * from its factories; modules import this type only.
 */
import type { IPostCompetitionEquipmentCheckRepository } from '@/main/modules/post-competition-equipment-control';
import type { IAdjudicationCaseRepository, TeamRosterRequestService } from '@/main/modules/adjudication-cases';
import type Database from 'better-sqlite3';

import type { AppConfigService } from '@/main/infrastructure/config/AppConfigService';
import type { WindowManager } from '@/main/infrastructure/window/WindowManager';
import type { AthleteSanctionService, ISanctionAuthorizationResolver } from '@/main/modules/athlete-sanctions';
import type {
  BackupCaptureReadinessService,
  BackupCaptureSourceReaders,
} from '@/main/modules/backup-capture-readiness';
import type {
  IChampionshipRecordReader,
  IEventDefinitionReader,
  IEventRepository,
  IFiringPointAssignmentRepository,
  IParticipantRepository,
} from '@/main/modules/championship';
import type { EstBackupCaptureService } from '@/main/modules/est-backup-capture';
import type { EstBackupSourceService } from '@/main/modules/est-backup-sources';
import type {
  EstBackupRecordImportService,
  EstBackupResultCheckService,
  EstBackupVerificationService,
} from '@/main/modules/est-backup-verification';
import type {
  EstChampionshipInspectionService,
  EstInspectionStartService,
} from '@/main/modules/est-championship-inspections';
import type { IOfficialSigningPolicy } from '@/main/modules/official-signing';
import type { EvidenceFileService, IEventEvidenceOriginals } from '@/main/modules/evidence-files';
import type { MqttRuntimeOptions } from '@/main/modules/mqtt';
import type { RelayAthleteLifecycleMode } from '@/main/modules/relay-athlete-lifecycle';
import type { IFinalControlRepository } from '@/main/modules/final-control';
import type { IMixedTeamFinalControlRepository } from '@/main/modules/mixed-team-final-control';
import type { FinalOperationService, IFinalOperationRepository } from '@/main/modules/final-operations';
import type { IFinalPlacementReviewRepository } from '@/main/modules/final-placement-review';
import type { IFinalRecoveryRepository } from '@/main/modules/final-recoveries';
import type { IFinalFiringRepository } from '@/main/modules/final-recovery-firing';
import type { IProtestRepository } from '@/main/modules/protests';
import type {
  IMalfunctionScoreSheetRepository,
  IQualificationMalfunctionRepository,
} from '@/main/modules/qualification-malfunctions';
import type { IRangeIncidentReportRepository } from '@/main/modules/incident-reports';
import type { IIrregularShotCaseRepository } from '@/main/modules/irregular-shot-cases';
import type { ILaneControlRepository } from '@/main/modules/lane-control';
import type { LaneTimerService } from '@/main/modules/lane-control/infra/LaneTimerService';
import type { MalfunctionScoreApplicationService } from '@/main/modules/malfunction-score-applications';
import type {
  ICompetitionShotJournal,
  IFiringWindowJournal,
  IShotObservationEvidenceJournal,
} from '@/main/modules/mqtt';
import type { ObservationReviewService } from '@/main/modules/observation-reviews';
import type { OperationalArchiveService } from '@/main/modules/operational-archives';
import type { OperationalSettingTarget } from '@/main/modules/operational-profiles';
import type { OperatorAccessService } from '@/main/modules/operator-access';
import type { PublicationReviewPolicyService } from '@/main/modules/publication-review-policies';
import type { IRangeInterruptionRepository } from '@/main/modules/range-interruptions';
import type { IReserveTransferRepository } from '@/main/modules/reserve-lane-transfers';
import type { RelayReadinessService } from '@/main/modules/relay-readiness';
import type {
  FinalResultDeclarationService,
  PrintableResultLists,
  ResultBoardSnapshotService,
  ResultPublicationService,
} from '@/main/modules/result-publication';
import type { ResultVerificationService } from '@/main/modules/result-verification';
import type {
  IEventResultRows,
  IFinalResultRepository,
  IFinalResultsReader,
  IQualificationResultsReader,
  IResultRepository,
} from '@/main/modules/results';
import type {
  ChampionshipOfficials,
  RecordClaimService,
  ResultsBookDistributionRegister,
  ResultsBookEditionService,
  ResultsBookWorkspace,
} from '@/main/modules/results-books';
import type { ScoreCorrectionService } from '@/main/modules/score-corrections';
import type {
  IScoringDecisionAdmissionPolicy,
  IScoringDecisionRepository,
  IScoringDecisionTargetResolver,
} from '@/main/modules/scoring-decisions';
import type { TargetExaminationService } from '@/main/modules/target-examinations';
import type { IMixedTeamFinalResultRepository, TeamResultsService } from '@/main/modules/team-results';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import type { ICompetitionDataGuard } from '@/main/shared-infra/operations/CompetitionDataGuard';
import type { ICompetitionStartReadiness } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import type { IParticipantEligibilityReader } from '@/main/shared-infra/operations/ParticipantEligibility';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';

/** Settings an installation passes through environment variables and command-line flags, read once at startup. */
export interface DirectorRuntimeOptions {
  readonly mqtt: MqttRuntimeOptions;
  readonly relayAthleteLifecycleMode: RelayAthleteLifecycleMode;
  /** The saika-node profile named by `--spectator-clock=`, whose clock the ranking board shows. */
  readonly spectatorClockProfile: string | undefined;
}

// ---------------------------------------------------------------------------
// ServiceRegistry — the services composition shares with modules
// ---------------------------------------------------------------------------

export interface ServiceRegistry {
  readonly equipmentChecks: IPostCompetitionEquipmentCheckRepository;
  readonly adjudicationCases: IAdjudicationCaseRepository;
  readonly estInspectionService: EstChampionshipInspectionService;
  readonly estInspectionStartService: EstInspectionStartService;
  readonly competitionStartReadiness: ICompetitionStartReadiness;
  readonly relayReadinessService: RelayReadinessService;
  readonly scoreCorrectionService: ScoreCorrectionService;
  readonly observationReviewService: ObservationReviewService;
  readonly evidenceFileService: EvidenceFileService;
  readonly malfunctionScoreApplicationService: MalfunctionScoreApplicationService;
  readonly database: Database.Database;
  readonly eventBus: TypedEventBus;
  readonly commandBus: CommandBus;
  readonly queryBus: QueryBus;
  readonly ipcRouter: IpcRouter;
  readonly windowManager: WindowManager;
  readonly laneControlRepository: ILaneControlRepository;
  readonly laneTimerService: LaneTimerService;
  readonly appConfigService: AppConfigService;
  readonly competitionTypeRegistry: CompetitionTypeRegistry;
  readonly finalOperationService: FinalOperationService;
  readonly resultRepository: IResultRepository;
  readonly finalResultRepository: IFinalResultRepository;
  readonly eventResultRows: IEventResultRows;
  readonly mixedTeamFinalResultRepository: IMixedTeamFinalResultRepository;
  readonly teamResultsService: TeamResultsService;
  readonly teamRosterRequests: TeamRosterRequestService;
  readonly estBackupRecordImportService: EstBackupRecordImportService;
  readonly estBackupSourceService: EstBackupSourceService;
  readonly estBackupResultCheckService: EstBackupResultCheckService;
  readonly estBackupVerificationService: EstBackupVerificationService;
  readonly estBackupCaptureService: EstBackupCaptureService;
  readonly scoringDecisionAdmissionPolicy: IScoringDecisionAdmissionPolicy;
  readonly scoringDecisionRepository: IScoringDecisionRepository;
  readonly scoringDecisionTargetResolver: IScoringDecisionTargetResolver;
  readonly competitionShotJournal: ICompetitionShotJournal;
  readonly firingWindowJournal: IFiringWindowJournal;
  readonly shotObservationEvidenceJournal: IShotObservationEvidenceJournal;
  readonly qualificationResultsReader: IQualificationResultsReader;
  readonly finalResultsReader: IFinalResultsReader;
  readonly resultVerificationService: ResultVerificationService;
  readonly rangeIncidentReportRepository: IRangeIncidentReportRepository;
  readonly targetExaminationService: TargetExaminationService;
  readonly rangeInterruptionRepository: IRangeInterruptionRepository;
  readonly participantRepository: IParticipantRepository;
  readonly firingPointAssignmentRepository: IFiringPointAssignmentRepository;
  readonly eventRepository: IEventRepository;
  readonly championshipRecordReader: IChampionshipRecordReader;
  readonly eventDefinitionReader: IEventDefinitionReader;
  readonly eventEvidenceOriginals: IEventEvidenceOriginals;
  readonly finalOperationRepository: IFinalOperationRepository;
  readonly finalControlRepository: IFinalControlRepository;
  readonly mixedTeamFinalControlRepository: IMixedTeamFinalControlRepository;
  readonly finalRecoveryRepository: IFinalRecoveryRepository;
  readonly finalFiringRepository: IFinalFiringRepository;
  readonly qualificationMalfunctionRepository: IQualificationMalfunctionRepository;
  readonly malfunctionScoreSheetRepository: IMalfunctionScoreSheetRepository;
  readonly protestRepository: IProtestRepository;
  readonly reserveTransferRepository: IReserveTransferRepository;
  /** Blocks clearing competition data while a reserve Lane transfer is pending. */
  readonly reserveTransferDataGuard: ICompetitionDataGuard;
  readonly competitionDataGuard: ICompetitionDataGuard;
  readonly finalPlacementReviewRepository: IFinalPlacementReviewRepository;
  readonly officialSigningPolicy: IOfficialSigningPolicy;
  readonly finalResultDeclarationService: FinalResultDeclarationService;
  readonly resultPublicationService: ResultPublicationService;
  readonly resultBoardSnapshotService: ResultBoardSnapshotService;
  readonly printableResultLists: PrintableResultLists;
  readonly irregularShotCaseRepository: IIrregularShotCaseRepository;
  readonly operationalArchiveService: OperationalArchiveService;
  readonly operationalSettingTargets: readonly OperationalSettingTarget[];
  readonly championshipOfficials: ChampionshipOfficials;
  readonly recordClaimService: RecordClaimService;
  readonly resultsBookEditionService: ResultsBookEditionService;
  readonly resultsBookDistributionRegister: ResultsBookDistributionRegister;
  readonly resultsBookWorkspace: ResultsBookWorkspace;
  readonly athleteSanctionService: AthleteSanctionService;
  readonly participantEligibilityReader: IParticipantEligibilityReader;
  readonly sanctionAuthorizationResolver: ISanctionAuthorizationResolver;
  readonly operatorAccessService: OperatorAccessService;
  readonly publicationReviewPolicyService: PublicationReviewPolicyService;
  readonly backupCaptureReadinessService: BackupCaptureReadinessService;
  readonly backupCaptureSources: BackupCaptureSourceReaders;
  readonly runtimeOptions: DirectorRuntimeOptions;
}
