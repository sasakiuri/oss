export interface CompetitionShotObservation {
  id: string;
  competitionId: string;
  laneId: string;
  sessionId: string;
  shotId: string;
  sourceObservationId: string | null;
  x: number | null;
  y: number | null;
  legacyRawScoreX10: number;
  deviceScoreX10: number | null;
  calculatedScoreX10: number;
  /** False for legacy payloads where the decimal value was reconstructed from rawScoreX10. */
  calculatedScoreAvailable: boolean;
  effectiveScoreX10: number;
  targetProfileId: string | null;
  scoringGaugeProfileId: string | null;
  innerTen: boolean;
  mode: 'SIGHTING' | 'MATCH';
  firedAt: Date;
  receivedAt: Date;
  stageIndex: number;
  scored: boolean;
  seriesIndex: number;
  shotNumberInSeries: number;
  isRecorded: boolean;
  isReplay: boolean;
  publishedAt: Date;
  observedAt: Date;
  payloadJson: string;
}

/** Fields used to display the shot history and resolve tied totals, without the original message. */
export type DisplayShotObservation = Pick<
  CompetitionShotObservation,
  | 'laneId'
  | 'sessionId'
  | 'shotId'
  | 'x'
  | 'y'
  | 'deviceScoreX10'
  | 'calculatedScoreX10'
  | 'calculatedScoreAvailable'
  | 'effectiveScoreX10'
  | 'targetProfileId'
  | 'innerTen'
  | 'mode'
  | 'firedAt'
  | 'stageIndex'
  | 'scored'
  | 'seriesIndex'
  | 'shotNumberInSeries'
  | 'isRecorded'
  | 'publishedAt'
>;

/** Append-only evidence port; it is independent from result calculation. */
export interface ICompetitionShotJournal {
  append(observation: CompetitionShotObservation): void;
  findByCompetition(competitionId: string): CompetitionShotObservation[];
  /** Same deliveries in journal order for stores that can read just the displayed fields. */
  findForDisplay?(competitionId: string): DisplayShotObservation[];
}
