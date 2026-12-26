// SPDX-License-Identifier: Apache-2.0
import { MalfunctionScoreApplicationService } from '@/main/modules/malfunction-score-applications';
import { MalfunctionQualificationScoreOverlaySource } from '@/main/modules/malfunction-score-applications/infra/MalfunctionQualificationScoreOverlaySource';
import { QualificationMalfunctionScoreLedger } from '@/main/modules/qualification-malfunctions';
import { ResultMalfunctionScoreTargetSource } from '@/main/modules/malfunction-score-applications/infra/ResultMalfunctionScoreTargetSource';
import { SqliteMalfunctionScoreApplicationRepository } from '@/main/modules/malfunction-score-applications/infra/SqliteMalfunctionScoreApplicationRepository';
import {
  AppliedReviewCorrections,
  ObservationReviewService,
  StoredReviewSubjects,
} from '@/main/modules/observation-reviews';
import { SqliteObservationReviewRepository } from '@/main/modules/observation-reviews/infra/SqliteObservationReviewRepository';
import { FinalResultsReader, QualificationResultsReader, ScoringDecisionTargetResolver } from '@/main/modules/results';
import { ScoreCorrectionService } from '@/main/modules/score-corrections';
import { CompositeScoreCorrectionCaseSource } from '@/main/modules/score-corrections/infra/CompositeScoreCorrectionCaseSource';
import {
  ExaminationScoreCorrectionCaseSource,
  StoredScoreCorrectionTargetSource,
} from '@/main/modules/score-corrections/infra/StoredScoreCorrectionSources';
import { FinalFiringScoreCorrectionCaseSource } from '@/main/modules/score-corrections/infra/FinalFiringScoreCorrectionCaseSource';
import { SqliteAppliedScoreCorrections } from '@/main/modules/score-corrections/infra/SqliteAppliedScoreCorrections';
import { SqliteScoreCorrectionRepository } from '@/main/modules/score-corrections/infra/SqliteScoreCorrectionRepository';
import { TeamResultsService } from '@/main/modules/team-results';
import { CompetitionTypeTeamTieBreakPolicyResolver } from '@/main/modules/team-results/infra/CompetitionTypeTeamTieBreakPolicyResolver';
import { SqliteFiledTeamEntries } from '@/main/modules/team-results/infra/SqliteFiledTeamEntries';
import { TeamRosterRequestService } from '@/main/modules/adjudication-cases';
import { SqliteAdjudicationCaseRepository } from '@/main/modules/adjudication-cases/infra/SqliteAdjudicationCaseRepository';
import { SqliteParticipantRosterRequests } from '@/main/modules/adjudication-cases/infra/SqliteParticipantRosterRequests';
import { SqliteTeamRosterRequestRepository } from '@/main/modules/adjudication-cases/infra/SqliteTeamRosterRequestRepository';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';

import type { CompetitionServices } from './createCompetitionServices';

type ScoringServicesDependencies = Pick<ServiceRegistry, 'database' | 'competitionTypeRegistry'> &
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
    | 'eventDefinitionReader'
    | 'qualificationMalfunctionRepository'
    | 'malfunctionScoreSheetRepository'
    | 'finalRecoveryRepository'
    | 'finalFiringRepository'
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
  scoringDecisionRepository,
  sanctionResultClassificationSource,
  finalPlacementReviewRepository,
  participantRepository,
  eventRepository: events,
  eventDefinitionReader,
  qualificationMalfunctionRepository: malfunctionScoreCases,
  malfunctionScoreSheetRepository,
  finalRecoveryRepository,
  finalFiringRepository,
  resultCompetitionScope: reviewCompetitionScope,
}: ScoringServicesDependencies) {
  const scoreCorrections = new SqliteScoreCorrectionRepository(database);
  const malfunctionScoreApplicationRepository = new SqliteMalfunctionScoreApplicationRepository(database);
  const malfunctionScoreApplicationService = new MalfunctionScoreApplicationService(
    new QualificationMalfunctionScoreLedger(malfunctionScoreCases),
    malfunctionScoreSheetRepository,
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
      eventDefinitionReader,
      qualificationOverlays,
    ),
    new CompositeScoreCorrectionCaseSource([
      new ExaminationScoreCorrectionCaseSource(targetExaminationRepository),
      new FinalFiringScoreCorrectionCaseSource(finalRecoveryRepository, finalFiringRepository),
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
    (eventId, id, pending) => reviewCompetitionScope.pendingOutsideEvent(eventId, id, pending),
  );
  const qualificationResultsReader = new QualificationResultsReader(
    eventDefinitionReader,
    resultRepository,
    scoringDecisionRepository,
    competitionTypeRegistry,
    participantRepository,
    sanctionResultClassificationSource,
    qualificationOverlays,
    scoreCorrectionService,
  );
  const finalResultsReader = new FinalResultsReader(
    eventDefinitionReader,
    finalResultRepository,
    scoringDecisionRepository,
    finalPlacementReviewRepository,
    sanctionResultClassificationSource,
    scoreCorrectionService,
  );
  const scoringDecisionTargetResolver = new ScoringDecisionTargetResolver(
    eventDefinitionReader,
    resultRepository,
    finalResultRepository,
  );
  const filedTeamEntries = new SqliteFiledTeamEntries(database);
  const teamResultsService = new TeamResultsService(
    participantRepository,
    filedTeamEntries,
    qualificationResultsReader,
    new CompetitionTypeTeamTieBreakPolicyResolver(eventDefinitionReader),
  );

  const adjudicationCases = new SqliteAdjudicationCaseRepository(database);
  return {
    adjudicationCases,
    malfunctionScoreApplicationService,
    scoreCorrectionService,
    observationReviewService,
    qualificationResultsReader,
    finalResultsReader,
    scoringDecisionTargetResolver,
    teamResultsService,
    appliedScoreCorrections: new SqliteAppliedScoreCorrections(database),
    participantRosterRequests: new SqliteParticipantRosterRequests(database),
    teamRosterRequests: new TeamRosterRequestService(
      new SqliteTeamRosterRequestRepository(database),
      adjudicationCases,
      participantRepository,
      filedTeamEntries,
      events,
    ),
  };
}

export type ScoringServices = ReturnType<typeof createScoringServices>;
