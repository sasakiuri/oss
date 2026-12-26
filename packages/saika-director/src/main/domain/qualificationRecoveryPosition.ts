// SPDX-License-Identifier: Apache-2.0

export interface QualificationRecoveryPosition {
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly expectedMatchProgramId: string;
  readonly expectedSeriesShotLimit: number;
  readonly expectedRecordedShots: number;
}

/** Select only the recorded series facts for the Lane, in wire order. */
export function recoveryPosition({
  stageIndex,
  seriesIndex,
  expectedMatchProgramId,
  expectedSeriesShotLimit,
  expectedRecordedShots,
}: QualificationRecoveryPosition): QualificationRecoveryPosition {
  return { stageIndex, seriesIndex, expectedMatchProgramId, expectedSeriesShotLimit, expectedRecordedShots };
}
