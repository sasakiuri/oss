// SPDX-License-Identifier: MIT
import { SqliteFinalFiringRepository } from '@/main/modules/final-recovery-firing/infra/SqliteFinalFiringRepository';
import { MalfunctionScoreApplicationService } from '@/main/modules/malfunction-score-applications';
import { MalfunctionQualificationScoreOverlaySource } from '@/main/modules/malfunction-score-applications/infra/MalfunctionQualificationScoreOverlaySource';
import { ResultMalfunctionScoreTargetSource } from '@/main/modules/malfunction-score-applications/infra/ResultMalfunctionScoreTargetSource';
import { SqliteMalfunctionScoreApplicationRepository } from '@/main/modules/malfunction-score-applications/infra/SqliteMalfunctionScoreApplicationRepository';
import {
  AppliedReviewCorrections,
  ObservationReviewService,
  StoredReviewSubjects,
} from '@/main/modules/observation-reviews';
import { SqliteObservationReviewRepository } from '@/main/modules/observation-reviews/infra/SqliteObservationReviewRepository';
import { SqliteMalfunctionScoreSheetRepository } from '@/main/modules/qualification-malfunctions/infra/SqliteMalfunctionScoreSheetRepository';
import { FinalResultsReader, QualificationResultsReader, ScoringDecisionTargetResolver } from '@/main/modules/results';
import { ScoreCorrectionService } from '@/main/modules/score-corrections';
import { CompositeScoreCorrectionCaseSource } from '@/main/modules/score-corrections/infra/CompositeScoreCorrectionCaseSource';
import {
  ExaminationScoreCorrectionCaseSource,
  StoredScoreCorrectionTargetSource,
} from '@/main/modules/score-corrections/infra/StoredScoreCorrectionSources';
import { FinalFiringScoreCorrectionCaseSource } from '@/main/modules/score-corrections/infra/FinalFiringScoreCorrectionCaseSource';
import { SqliteScoreCorrectionRepository } from '@/main/modules/score-corrections/infra/SqliteScoreCorrectionRepository';
import { TeamResultsService } from '@/main/modules/team-results';
import { CompetitionTypeTeamTieBreakPolicyResolver } from '@/main/modules/team-results/infra/CompetitionTypeTeamTieBreakPolicyResolver';
import { SqliteFiledTeamEntries } from '@/main/modules/team-results/infra/SqliteFiledTeamEntries';
import { TeamRosterRequestService } from '@/main/modules/adjudication-cases';
import { SqliteAdjudicationCaseRepository } from '@/main/modules/adjudication-cases/infra/SqliteAdjudicationCaseRepository';
import { SqliteTeamRosterRequestRepository } from '@/main/modules/adjudication-cases/infra/SqliteTeamRosterRequestRepository';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';

import type { CompetitionServices } from './createCompetitionServices';

type ScoringServicesDependencies = Pick<ServiceRegistry, 'database' | 'competitionTypeRegistry' | 'queryBus'> &
  Pick<
    CompetitionServices,
    | 'resultRepository'
    | 'finalResultRepository'
    | 'targetExaminationRepository'
    | 'competitionShotJournal'
    | 'shotObservationEvidenceJournal'
    | 'firingWindowJournal'
    | 'scoringDecisionRepository'
    | 'finalPlacementReviewRepository'
    | 'sanctionResultClassificationSource'
    | 'participantRepository'
    | 'eventRepository'
    | 'qualificationMalfunctionRepository'
    | 'finalRecoveryRepository'
    | 'resultCompetitionScope'
  >;

/** Composes scoring services from explicit dependencies. */
export function createScoringServices({
  database,
  resultRepository,
  competitionTypeRegistry,
  finalResultRepository,
  targetExaminationRepository,
  competitionShotJournal,
  shotObservationEvidenceJournal,
  firingWindowJournal,
  queryBus,
  scoringDecisionRepository,
  sanctionResultClassificationSource,
  finalPlacementReviewRepository,
  participantRepository,
  eventRepository: events,
  qualificationMalfunctionRepository: malfunctionScoreCases,
  finalRecoveryRepository,
  resultCompetitionScope: reviewCompetitionScope,
}: ScoringServicesDependencies) {
  const scoreCorrections = new SqliteScoreCorrectionRepository(database);
  const malfunctionScoreApplicationRepository = new SqliteMalfunctionScoreApplicationRepository(database);
  const malfunctionScoreApplicationService = new MalfunctionScoreApplicationService(
    malfunctionScoreCases,
    new SqliteMalfunctionScoreSheetRepository(database),
    malfunctionScoreApplicationRepository,
    new ResultMalfunctionScoreTargetSource(resultRepository, events, competitionTypeRegistry),
  );
  const qualificationOverlays = new MalfunctionQualificationScoreOverlaySource(
    malfunctionScoreApplicationRepository,
    malfunctionScoreCases,
  );
  const scoreCorrectionService = new ScoreCorrectionService(
    scoreCorrections,
    new StoredScoreCorrectionTargetSource(
      resultRepository,
      finalResultRepository,
      events,
      competitionTypeRegistry,
      qualificationOverlays,
    ),
    new CompositeScoreCorrectionCaseSource([
      new ExaminationScoreCorrectionCaseSource(targetExaminationRepository),
      new FinalFiringScoreCorrectionCaseSource(finalRecoveryRepository, new SqliteFinalFiringRepository(database)),
    ]),
  );
  const observationReviewService = new ObservationReviewService(
    new StoredReviewSubjects(
      shotObservationEvidenceJournal,
      firingWindowJournal,
      (id) => reviewCompetitionScope.qualificationSourceSessions(id),
      competitionShotJournal,
    ),
    new SqliteObservationReviewRepository(database),
    new AppliedReviewCorrections(scoreCorrections, scoreCorrectionService, (eventId, scope) =>
      reviewCompetitionScope.competitionIds(eventId, scope),
    ),
    (eventId, scope) => reviewCompetitionScope.competitionIds(eventId, scope),
    undefined,
    (eventId, id) => reviewCompetitionScope.pendingOutsideEvent(eventId, id),
  );
  const qualificationResultsReader = new QualificationResultsReader(
    queryBus,
    resultRepository,
    scoringDecisionRepository,
    competitionTypeRegistry,
    participantRepository,
    sanctionResultClassificationSource,
    qualificationOverlays,
    scoreCorrectionService,
  );
  const finalResultsReader = new FinalResultsReader(
    queryBus,
    finalResultRepository,
    scoringDecisionRepository,
    finalPlacementReviewRepository,
    competitionTypeRegistry,
    sanctionResultClassificationSource,
    scoreCorrectionService,
  );
  const scoringDecisionTargetResolver = new ScoringDecisionTargetResolver(
    queryBus,
    resultRepository,
    finalResultRepository,
    competitionTypeRegistry,
  );
  const filedTeamEntries = new SqliteFiledTeamEntries(database);
  const teamResultsService = new TeamResultsService(
    participantRepository,
    filedTeamEntries,
    qualificationResultsReader,
    new CompetitionTypeTeamTieBreakPolicyResolver(queryBus, competitionTypeRegistry),
  );

  return {
    malfunctionScoreApplicationService,
    scoreCorrectionService,
    observationReviewService,
    qualificationResultsReader,
    finalResultsReader,
    scoringDecisionTargetResolver,
    teamResultsService,
    teamRosterRequests: new TeamRosterRequestService(
      new SqliteTeamRosterRequestRepository(database),
      new SqliteAdjudicationCaseRepository(database),
      participantRepository,
      filedTeamEntries,
      events,
    ),
  };
}

export type ScoringServices = ReturnType<typeof createScoringServices>;
