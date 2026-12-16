// SPDX-License-Identifier: MIT
import { AthleteSanctionService } from '@/main/modules/athlete-sanctions';
import { AthleteSanctionParticipantEligibilityReader } from '@/main/modules/athlete-sanctions/infra/AthleteSanctionParticipantEligibilityReader';
import { AthleteSanctionResultClassificationSource } from '@/main/modules/athlete-sanctions/infra/AthleteSanctionResultClassificationSource';
import { ChampionshipAthleteEntryReferenceSource } from '@/main/modules/athlete-sanctions/infra/ChampionshipAthleteEntryReferenceSource';
import { SqliteAthleteSanctionRepository } from '@/main/modules/athlete-sanctions/infra/SqliteAthleteSanctionRepository';
import { EventDefinitionReader } from '@/main/modules/championship';
import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import { SqliteEventRepository } from '@/main/modules/championship/infra/SqliteEventRepository';
import { SqliteEventSummaryReader } from '@/main/modules/championship/infra/SqliteEventSummaryReader';
import { SqliteFiringPointAssignmentRepository } from '@/main/modules/championship/infra/SqliteFiringPointAssignmentRepository';
import { SqliteParticipantRepository } from '@/main/modules/championship/infra/SqliteParticipantRepository';
import { SqliteFinalControlRepository } from '@/main/modules/final-control/infra/SqliteFinalControlRepository';
import { SqliteFinalPlacementReviewRepository } from '@/main/modules/final-placement-review/infra/SqliteFinalPlacementReviewRepository';
import { SqliteFinalRecoveryRepository } from '@/main/modules/final-recoveries/infra/SqliteFinalRecoveryRepository';
import { SqliteFinalFiringRepository } from '@/main/modules/final-recovery-firing/infra/SqliteFinalFiringRepository';
import { SqliteProtestRepository } from '@/main/modules/protests/infra/SqliteProtestRepository';
import { SqliteMalfunctionScoreSheetRepository } from '@/main/modules/qualification-malfunctions/infra/SqliteMalfunctionScoreSheetRepository';
import { SqliteQualificationMalfunctionRepository } from '@/main/modules/qualification-malfunctions/infra/SqliteQualificationMalfunctionRepository';
import { SqliteChampionshipOfficialLedger } from '@/main/modules/results-books/infra/SqliteChampionshipOfficialLedger';
import { SqliteEventEvidenceOriginals } from '@/main/modules/evidence-files/infra/SqliteEventEvidenceOriginals';
import { SqliteEventResultRows } from '@/main/modules/results/infra/SqliteEventResultRows';
import { SqliteResultCompetitionScope } from '@/main/modules/results/infra/SqliteResultCompetitionScope';
import { SqliteRangeIncidentReportRepository } from '@/main/modules/incident-reports/infra/SqliteRangeIncidentReportRepository';
import { SqliteIrregularShotCaseRepository } from '@/main/modules/irregular-shot-cases/infra/SqliteIrregularShotCaseRepository';
import { SqliteLaneControlRepository } from '@/main/modules/lane-control/infra/SqliteLaneControlRepository';
import { SqliteMixedTeamFinalControlRepository } from '@/main/modules/mixed-team-final-control/infra/SqliteMixedTeamFinalControlRepository';
import { SqliteCompetitionShotJournal } from '@/main/modules/mqtt/infra/SqliteCompetitionShotJournal';
import { SqliteFiringWindowJournal } from '@/main/modules/mqtt/infra/SqliteFiringWindowJournal';
import { SqliteShotObservationEvidenceJournal } from '@/main/modules/mqtt/infra/SqliteShotObservationEvidenceJournal';
import { InterruptionCompetitionDataGuard } from '@/main/modules/range-interruptions';
import { SqliteRangeInterruptionRepository } from '@/main/modules/range-interruptions/infra/SqliteRangeInterruptionRepository';
import { ReserveTransferDataGuard } from '@/main/modules/reserve-lane-transfers';
import { SqliteReserveTransferRepository } from '@/main/modules/reserve-lane-transfers/infra/SqliteReserveTransferRepository';
import { OfficialResultLists } from '@/main/modules/result-publication';
import { SqliteFinalResultDeclarationRepository } from '@/main/modules/result-publication/infra/SqliteFinalResultDeclarationRepository';
import { SqliteResultPublicationRepository } from '@/main/modules/result-publication/infra/SqliteResultPublicationRepository';
import { SqliteResultVerificationRepository } from '@/main/modules/result-verification/infra/SqliteResultVerificationRepository';
import { SqliteFinalResultRepository } from '@/main/modules/results/infra/SqliteFinalResultRepository';
import { SqliteResultRepository } from '@/main/modules/results/infra/SqliteResultRepository';
import { SqliteScoringDecisionRepository } from '@/main/modules/scoring-decisions/infra/SqliteScoringDecisionRepository';
import { SqliteStartListScheduleReader } from '@/main/modules/start-lists/infra/SqliteStartListScheduleReader';
import { EvidenceHoldCompetitionDataGuard, TargetExaminationService } from '@/main/modules/target-examinations';
import { SqliteTargetExaminationRepository } from '@/main/modules/target-examinations/infra/SqliteTargetExaminationRepository';
import { SqliteMixedTeamFinalResultRepository } from '@/main/modules/team-results/infra/SqliteMixedTeamFinalResultRepository';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';
import { CompositeCompetitionDataGuard } from '@/main/shared-infra/operations/CompositeCompetitionDataGuard';

type CompetitionServicesDependencies = Pick<ServiceRegistry, 'database' | 'competitionTypeRegistry'>;

/** Composes competition services from explicit dependencies. */
export function createCompetitionServices({ database, competitionTypeRegistry }: CompetitionServicesDependencies) {
  const eventRepository = new SqliteEventRepository(database, competitionTypeRegistry);
  const laneControlRepository = new SqliteLaneControlRepository(database);
  const resultRepository = new SqliteResultRepository(database);
  const finalResultRepository = new SqliteFinalResultRepository(database);
  const eventResultRows = new SqliteEventResultRows(database);
  const mixedTeamFinalResultRepository = new SqliteMixedTeamFinalResultRepository(database);
  const participantRepository = new SqliteParticipantRepository(database);
  const firingPointAssignmentRepository = new SqliteFiringPointAssignmentRepository(database);
  const eventSummaryReader = new SqliteEventSummaryReader(database);
  const championshipRecordReader = new SqliteChampionshipRecordReader(database);
  const startListScheduleReader = new SqliteStartListScheduleReader(database);
  const eventDefinitionReader = new EventDefinitionReader(eventRepository, competitionTypeRegistry);
  const scoringDecisionRepository = new SqliteScoringDecisionRepository(database);
  const competitionShotJournal = new SqliteCompetitionShotJournal(database);
  const firingWindowJournal = new SqliteFiringWindowJournal(database);
  const shotObservationEvidenceJournal = new SqliteShotObservationEvidenceJournal(database);
  const resultVerificationRepository = new SqliteResultVerificationRepository(database);
  const rangeIncidentReportRepository = new SqliteRangeIncidentReportRepository(database);
  const targetExaminationRepository = new SqliteTargetExaminationRepository(database);
  const targetExaminationService = new TargetExaminationService(targetExaminationRepository);
  const rangeInterruptionRepository = new SqliteRangeInterruptionRepository(database);
  const finalControlRepository = new SqliteFinalControlRepository(database);
  const mixedTeamFinalControlRepository = new SqliteMixedTeamFinalControlRepository(database);
  const finalRecoveryRepository = new SqliteFinalRecoveryRepository(database);
  const finalFiringRepository = new SqliteFinalFiringRepository(database);
  const qualificationMalfunctionRepository = new SqliteQualificationMalfunctionRepository(database);
  const malfunctionScoreSheetRepository = new SqliteMalfunctionScoreSheetRepository(database);
  const protestRepository = new SqliteProtestRepository(database);
  const resultCompetitionScope = new SqliteResultCompetitionScope(database);
  const championshipOfficialLedger = new SqliteChampionshipOfficialLedger(database);
  const eventEvidenceOriginals = new SqliteEventEvidenceOriginals(database);
  const reserveTransferRepository = new SqliteReserveTransferRepository(database);
  const reserveTransferDataGuard = new ReserveTransferDataGuard(reserveTransferRepository);
  const competitionDataGuard = new CompositeCompetitionDataGuard([
    reserveTransferDataGuard,
    new EvidenceHoldCompetitionDataGuard(targetExaminationRepository),
    new InterruptionCompetitionDataGuard(rangeInterruptionRepository),
  ]);
  const finalPlacementReviewRepository = new SqliteFinalPlacementReviewRepository(database);
  const resultPublicationRepository = new SqliteResultPublicationRepository(database);
  const finalResultDeclarationRepository = new SqliteFinalResultDeclarationRepository(database);
  // Other modules learn what is Official from result-publication, not from its journal and declarations.
  const officialResultLists = new OfficialResultLists(resultPublicationRepository, finalResultDeclarationRepository);
  const irregularShotCaseRepository = new SqliteIrregularShotCaseRepository(database);
  const athleteSanctionRepository = new SqliteAthleteSanctionRepository(database);
  const athleteEntryReferenceSource = new ChampionshipAthleteEntryReferenceSource(championshipRecordReader);
  const athleteSanctionService = new AthleteSanctionService(athleteSanctionRepository, athleteEntryReferenceSource);
  const sanctionResultClassificationSource = new AthleteSanctionResultClassificationSource(
    athleteSanctionRepository,
    athleteEntryReferenceSource,
  );
  const participantEligibilityReader = new AthleteSanctionParticipantEligibilityReader(
    athleteSanctionRepository,
    athleteEntryReferenceSource,
  );

  return {
    eventRepository,
    qualificationMalfunctionRepository,
    malfunctionScoreSheetRepository,
    protestRepository,
    resultCompetitionScope,
    championshipOfficialLedger,
    eventEvidenceOriginals,
    laneControlRepository,
    resultRepository,
    finalResultRepository,
    eventResultRows,
    mixedTeamFinalResultRepository,
    participantRepository,
    firingPointAssignmentRepository,
    eventSummaryReader,
    championshipRecordReader,
    startListScheduleReader,
    eventDefinitionReader,
    scoringDecisionRepository,
    competitionShotJournal,
    firingWindowJournal,
    shotObservationEvidenceJournal,
    resultVerificationRepository,
    rangeIncidentReportRepository,
    targetExaminationRepository,
    targetExaminationService,
    rangeInterruptionRepository,
    finalControlRepository,
    mixedTeamFinalControlRepository,
    finalRecoveryRepository,
    finalFiringRepository,
    reserveTransferRepository,
    reserveTransferDataGuard,
    competitionDataGuard,
    finalPlacementReviewRepository,
    resultPublicationRepository,
    finalResultDeclarationRepository,
    officialResultLists,
    irregularShotCaseRepository,
    athleteSanctionRepository,
    athleteEntryReferenceSource,
    athleteSanctionService,
    sanctionResultClassificationSource,
    participantEligibilityReader,
  };
}

export type CompetitionServices = ReturnType<typeof createCompetitionServices>;
