/** Each module receives only the ServiceRegistry entries listed in its deps array. */

import type { RulePackRegistry } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';

import type { AppConfigService } from '@/main/infrastructure/config/AppConfigService';
import type { WindowManager } from '@/main/infrastructure/window/WindowManager';
import type { AthleteSanctionService, ISanctionAuthorizationResolver } from '@/main/modules/athlete-sanctions';
import type {
  BackupCaptureReadinessService,
  BackupCaptureSourceReaders,
} from '@/main/modules/backup-capture-readiness';
import type {
  IEventRepository,
  IEventSummaryReader,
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
import type { EstInspectionStartService } from '@/main/modules/est-championship-inspections';
import type { IOfficialSigningPolicy } from '@/main/modules/official-signing';
import type { EvidenceFileService } from '@/main/modules/evidence-files';
import type { IFinalControlRepository } from '@/main/modules/final-control';
import type { IMixedTeamFinalControlRepository } from '@/main/modules/mixed-team-final-control';
import type { FinalOperationService, IFinalOperationRepository } from '@/main/modules/final-operations';
import type { IFinalPlacementReviewRepository } from '@/main/modules/final-placement-review';
import type { IFinalRecoveryRepository } from '@/main/modules/final-recoveries';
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
  IResultPublicationPolicyResolver,
  IResultPublicationReadiness,
  IResultPublicationRepository,
} from '@/main/modules/result-publication';
import type { IResultVerificationRepository, ResultVerificationService } from '@/main/modules/result-verification';
import type {
  IFinalResultRepository,
  IFinalResultsReader,
  IQualificationResultsReader,
  IResultRepository,
  IResultDisplayReader,
} from '@/main/modules/results';
import type { ResultsBookService } from '@/main/modules/results-books';
import type { ScoreCorrectionService } from '@/main/modules/score-corrections';
import type {
  IScoringDecisionAdmissionPolicy,
  IScoringDecisionRepository,
  IScoringDecisionTargetResolver,
} from '@/main/modules/scoring-decisions';
import type { ITargetExaminationRepository, TargetExaminationService } from '@/main/modules/target-examinations';
import type { IMixedTeamFinalResultRepository, TeamResultsService } from '@/main/modules/team-results';
import type { SqliteTeamRosterRequests } from '@/main/modules/adjudication-cases/infra/SqliteTeamRosterRequests';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { EventForwardingRule, TransformerForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';
import type { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import type { ICompetitionDataGuard } from '@/main/shared-infra/operations/CompetitionDataGuard';
import type { ICompetitionStartReadiness } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import type { IParticipantEligibilityReader } from '@/main/shared-infra/operations/ParticipantEligibility';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';

// Re-export for convenience
export type { EventForwardingRule, TransformerForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

// ---------------------------------------------------------------------------
// ServiceRegistry — single flat record of all injectable services
// ---------------------------------------------------------------------------

export interface ServiceRegistry {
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
  readonly rulePackRegistry: RulePackRegistry;
  readonly finalOperationService: FinalOperationService;
  readonly resultRepository: IResultRepository;
  readonly finalResultRepository: IFinalResultRepository;
  readonly mixedTeamFinalResultRepository: IMixedTeamFinalResultRepository;
  readonly teamResultsService: TeamResultsService;
  readonly teamRosterRequests: SqliteTeamRosterRequests;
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
  readonly qualificationResultsReader: IQualificationResultsReader & IResultDisplayReader;
  readonly finalResultsReader: IFinalResultsReader & IResultDisplayReader;
  readonly resultVerificationRepository: IResultVerificationRepository;
  readonly resultVerificationService: ResultVerificationService;
  readonly rangeIncidentReportRepository: IRangeIncidentReportRepository;
  readonly targetExaminationRepository: ITargetExaminationRepository;
  readonly targetExaminationService: TargetExaminationService;
  readonly rangeInterruptionRepository: IRangeInterruptionRepository;
  readonly participantRepository: IParticipantRepository;
  readonly firingPointAssignmentRepository: IFiringPointAssignmentRepository;
  readonly eventRepository: IEventRepository;
  readonly eventSummaryReader: IEventSummaryReader;
  readonly finalOperationRepository: IFinalOperationRepository;
  readonly finalControlRepository: IFinalControlRepository;
  readonly mixedTeamFinalControlRepository: IMixedTeamFinalControlRepository;
  readonly finalRecoveryRepository: IFinalRecoveryRepository;
  readonly reserveTransferRepository: IReserveTransferRepository;
  /** Blocks clearing competition data while a reserve Lane transfer is pending. */
  readonly reserveTransferDataGuard: ICompetitionDataGuard;
  readonly competitionDataGuard: ICompetitionDataGuard;
  readonly finalPlacementReviewRepository: IFinalPlacementReviewRepository;
  readonly officialSigningPolicy: IOfficialSigningPolicy;
  readonly resultPublicationRepository: IResultPublicationRepository;
  readonly resultPublicationReadiness: IResultPublicationReadiness;
  readonly resultPublicationPolicyResolver: IResultPublicationPolicyResolver;
  readonly finalResultDeclarationService: FinalResultDeclarationService;
  readonly irregularShotCaseRepository: IIrregularShotCaseRepository;
  readonly operationalArchiveService: OperationalArchiveService;
  readonly operationalSettingTargets: readonly OperationalSettingTarget[];
  readonly resultsBookService: ResultsBookService;
  readonly athleteSanctionService: AthleteSanctionService;
  readonly participantEligibilityReader: IParticipantEligibilityReader;
  readonly sanctionAuthorizationResolver: ISanctionAuthorizationResolver;
  readonly operatorAccessService: OperatorAccessService;
  readonly publicationReviewPolicyService: PublicationReviewPolicyService;
  readonly backupCaptureReadinessService: BackupCaptureReadinessService;
  readonly backupCaptureSources: BackupCaptureSourceReaders;
}

// ---------------------------------------------------------------------------
// ModuleOutput — what a module can return from register()
// ---------------------------------------------------------------------------

export interface LifecycleEntry {
  readonly name: string;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface ModuleOutput {
  lifecycle?: LifecycleEntry[];
  eventForwarding?: (EventForwardingRule | TransformerForwardingRule)[];
}

// ---------------------------------------------------------------------------
// ModuleDefinition — generic, deps-driven
// ---------------------------------------------------------------------------

export interface ModuleDefinition<TDeps extends keyof ServiceRegistry = keyof ServiceRegistry> {
  readonly name: string;
  readonly deps: readonly TDeps[];
  register(ctx: Pick<ServiceRegistry, TDeps>): ModuleOutput | void;
}

/** Declares a module; the services `register` receives are inferred from `deps`. */
export function defineModule<const TDeps extends keyof ServiceRegistry>(
  definition: ModuleDefinition<TDeps>,
): ModuleDefinition<TDeps> {
  return definition;
}
