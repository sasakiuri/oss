// SPDX-License-Identifier: Apache-2.0
import { adjudicationCasesModule } from '@/main/modules/adjudication-cases/adjudicationCases.module';
import { athleteSanctionsModule } from '@/main/modules/athlete-sanctions/athleteSanctions.module';
import { backupCaptureReadinessModule } from '@/main/modules/backup-capture-readiness/backupCaptureReadiness.module';
import { boardModule } from '@/main/modules/board/board.module';
import { championshipModule } from '@/main/modules/championship/championship.module';
import { competitionAnnouncementsModule } from '@/main/modules/competition-announcements/competitionAnnouncements.module';
import { eliminationPlanningModule } from '@/main/modules/elimination-planning/eliminationPlanning.module';
import { equipmentRegistryModule } from '@/main/modules/equipment-registry/equipmentRegistry.module';
import { estBackupVerificationModule } from '@/main/modules/est-backup-verification/estBackupVerification.module';
import { estChampionshipInspectionsModule } from '@/main/modules/est-championship-inspections/estChampionshipInspections.module';
import { estComplaintsModule } from '@/main/modules/est-complaints/estComplaints.module';
import { evidenceFilesModule } from '@/main/modules/evidence-files/evidenceFiles.module';
import { finalControlModule } from '@/main/modules/final-control/finalControl.module';
import { finalOperationsModule } from '@/main/modules/final-operations/finalOperations.module';
import { finalPlacementReviewModule } from '@/main/modules/final-placement-review/finalPlacementReview.module';
import { finalRecoveriesModule } from '@/main/modules/final-recoveries/finalRecoveries.module';
import { finalRecoveryFiringModule } from '@/main/modules/final-recovery-firing/finalRecoveryFiring.module';
import { incidentReportsModule } from '@/main/modules/incident-reports/incidentReports.module';
import { irregularShotCasesModule } from '@/main/modules/irregular-shot-cases/irregularShotCases.module';
import { laneControlModule } from '@/main/modules/lane-control/laneControl.module';
import { malfunctionScoreApplicationsModule } from '@/main/modules/malfunction-score-applications/malfunctionScoreApplications.module';
import { mixedTeamFinalControlModule } from '@/main/modules/mixed-team-final-control/mixedTeamFinalControl.module';
import { mixedTeamTimeoutsModule } from '@/main/modules/mixed-team-timeouts/mixedTeamTimeouts.module';
import { mqttModule } from '@/main/modules/mqtt/mqtt.module';
import { observationReviewsModule } from '@/main/modules/observation-reviews/observationReviews.module';
import { operationalArchivesModule } from '@/main/modules/operational-archives/operationalArchives.module';
import { operationalTemplatesModule } from '@/main/modules/operational-templates/operationalTemplates.module';
import { operatorAccessModule } from '@/main/modules/operator-access/operatorAccess.module';
import { postCompetitionEquipmentControlModule } from '@/main/modules/post-competition-equipment-control/postCompetitionEquipmentControl.module';
import { productionOperationsModule } from '@/main/modules/production-operations/productionOperations.module';
import { receiptDeskModule } from '@/main/modules/receipt-desk/receiptDesk.module';
import { protestsModule } from '@/main/modules/protests/protests.module';
import { publicationReviewPoliciesModule } from '@/main/modules/publication-review-policies/publicationReviewPolicies.module';
import { qualificationMalfunctionsModule } from '@/main/modules/qualification-malfunctions/qualificationMalfunctions.module';
import { rangeInterruptionsModule } from '@/main/modules/range-interruptions/rangeInterruptions.module';
import { relayAthleteLifecycleModule } from '@/main/modules/relay-athlete-lifecycle/relayAthleteLifecycle.module';
import { relayReadinessModule } from '@/main/modules/relay-readiness/relayReadiness.module';
import { reserveLaneTransfersModule } from '@/main/modules/reserve-lane-transfers/reserveLaneTransfers.module';
import { resultPublicationModule } from '@/main/modules/result-publication/resultPublication.module';
import { resultVerificationModule } from '@/main/modules/result-verification/resultVerification.module';
import { resultsModule } from '@/main/modules/results/results.module';
import { resultsBooksModule } from '@/main/modules/results-books/resultsBooks.module';
import { scoreCorrectionsModule } from '@/main/modules/score-corrections/scoreCorrections.module';
import { scoringDecisionsModule } from '@/main/modules/scoring-decisions/scoringDecisions.module';
import { squaddingModule } from '@/main/modules/squadding/squadding.module';
import { startListsModule } from '@/main/modules/start-lists/startLists.module';
import { targetExaminationsModule } from '@/main/modules/target-examinations/targetExaminations.module';
import { teamResultsModule } from '@/main/modules/team-results/teamResults.module';
import { vistaModule } from '@/main/modules/vista/vista.module';
import type { ModuleDefinition } from '@/main/shared-infra/module/ModuleDefinition';

// Static module list (Vite/Electron safe — no dynamic import)
export const directorModules = [
  operatorAccessModule,
  publicationReviewPoliciesModule,
  backupCaptureReadinessModule,
  observationReviewsModule,
  malfunctionScoreApplicationsModule,
  scoreCorrectionsModule,
  evidenceFilesModule,
  championshipModule,
  athleteSanctionsModule,
  laneControlModule,
  scoringDecisionsModule,
  resultsModule,
  boardModule,
  competitionAnnouncementsModule,
  targetExaminationsModule,
  estComplaintsModule,
  rangeInterruptionsModule,
  relayReadinessModule,
  relayAthleteLifecycleModule,
  estChampionshipInspectionsModule,
  postCompetitionEquipmentControlModule,
  equipmentRegistryModule,
  operationalTemplatesModule,
  eliminationPlanningModule,
  teamResultsModule,
  protestsModule,
  receiptDeskModule,
  estBackupVerificationModule,
  finalControlModule,
  adjudicationCasesModule,
  irregularShotCasesModule,
  operationalArchivesModule,
  resultsBooksModule,
  finalOperationsModule,
  finalRecoveriesModule,
  qualificationMalfunctionsModule,
  startListsModule,
  mixedTeamFinalControlModule,
  squaddingModule,
  productionOperationsModule,
  mixedTeamTimeoutsModule,
  mqttModule,
  reserveLaneTransfersModule,
  finalRecoveryFiringModule,
  resultVerificationModule,
  resultPublicationModule,
  incidentReportsModule,
  finalPlacementReviewModule,
  vistaModule,
] satisfies readonly ModuleDefinition[];
