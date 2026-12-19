// Domain entities
export { Result } from './domain/Result';
export { assembleRankingEvidence } from './domain/RankingEvidenceAssembler';
export { rankWithTies } from './domain/rankWithTies';
export { qualificationScoreSourceDigest } from './application/QualificationScoreOverlaySource';
export * from './application/ResultScoreCorrectionSource';
export {
  finalSeriesLayout,
  qualificationSeriesLayout,
  seriesIndexOfShot,
  type QualificationSeriesLayout,
} from './domain/FiledSeriesLayout';
export type {
  ResultListProjections,
  QualificationResultProjection,
  ResultDisplayProjection,
} from './application/ResultDisplayProjection';
export type {
  IQualificationScoreOverlaySource,
  QualificationScoreOverlay,
  QualificationScoreOverlayHistory,
} from './application/QualificationScoreOverlaySource';
export { ResultId } from './domain/ResultId';
export type { IResultRepository } from './domain/IResultRepository';
export type { IFinalResultRepository } from './domain/IFinalResultRepository';
export type { EventResultLink, EventResultSubject, IEventResultRows } from './domain/IEventResultRows';
export { QualificationResultsReader, type IQualificationResultsReader } from './application/QualificationResultsReader';
export {
  FinalResultsReader,
  PLACEMENT_REVIEW_ISSUE,
  type FinalResultsSnapshot,
  type IFinalResultsReader,
} from './application/FinalResultsReader';
export { ScoringDecisionTargetResolver } from './application/ScoringDecisionTargetResolver';
export {
  applyResultClassificationOverlay,
  type IResultClassificationOverlaySource,
  type ResultClassificationOverlay,
} from './application/ResultClassificationOverlaySource';

// Module definition
export { resultsModule } from './results.module';
export { FileCompetitionResultsToken } from './application/tokens';
export type {
  PublishMqttResultsCommand,
  PublishMqttResultLane,
  PublishResultsResponse,
} from './application/commands/PublishMqttResults';
