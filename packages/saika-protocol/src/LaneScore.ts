// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

const HitMissResultProjectionSchema = z.object({
  type: z.literal('HIT_MISS'),
  source: z.literal('EFFECTIVE_SCORE_X10'),
  hitThresholdX10: z.number().int().min(0).max(109),
  hitValueX10: z.literal(10),
  missValueX10: z.literal(0),
  displayUnit: z.literal('HITS'),
  preserveSourceScore: z.literal(true),
  ruleReference: z.string().min(1),
});

const SeriesScoreSchema = z.object({
  seriesIndex: z.number().int().min(0),
  shots: z.array(z.number().int().min(0).max(109)),
  seriesTotalX10: z.number().int().min(0),
  isComplete: z.boolean(),
  sourceShotsX10: z.array(z.number().int().min(0).max(109)).optional(),
  sourceSeriesTotalX10: z.number().int().min(0).optional(),
});

export const LaneScorePayloadSchema = z
  .object({
    competitionId: z.string().uuid(),
    laneId: z.string().uuid(),
    sessionId: z.string().uuid(),
    totalScoreX10: z.number().int().min(0),
    totalShotCount: z.number().int().min(0),
    acc: z.enum(['RING', 'DECIMAL']),
    resultProjection: HitMissResultProjectionSchema.optional(),
    sourceTotalScoreX10: z.number().int().min(0).optional(),
    stages: z.array(
      z.object({
        stageIndex: z.number().int().min(0),
        stageName: z.string(),
        stageTotalX10: z.number().int().min(0),
        sourceStageTotalX10: z.number().int().min(0).optional(),
        series: z.array(SeriesScoreSchema),
      }),
    ),
    finalSnapshotCommandId: z.string().uuid().optional(),
    sourceAssignment: z
      .object({
        participantId: z.string().min(1),
        assignedAt: z.string().datetime(),
        sessionStartedAt: z.string().datetime(),
        registeredSessionId: z.string().uuid().optional(),
      })
      .nullable()
      .optional(),
    publishedAt: z.string().datetime(),
  })
  .superRefine((score, context) => {
    const check: ScoreCheck = {
      acc: score.acc,
      projection: score.resultProjection,
      issue: (path, message) => context.addIssue({ code: 'custom', path, message }),
    };
    const stageIndices = new Set<number>();
    let declaredTotalX10 = 0;
    let declaredSourceTotalX10 = 0;
    let recordedShotCount = 0;
    score.stages.forEach((stage, stagePosition) => {
      const path = ['stages', stagePosition];
      if (stageIndices.has(stage.stageIndex)) {
        check.issue([...path, 'stageIndex'], `Duplicate stageIndex ${stage.stageIndex}`);
      }
      stageIndices.add(stage.stageIndex);
      const totals = checkStage(check, stage, path);
      declaredTotalX10 += stage.stageTotalX10;
      declaredSourceTotalX10 += totals.sourceTotalX10;
      recordedShotCount += totals.shotCount;
    });

    if (score.totalScoreX10 !== declaredTotalX10) {
      check.issue(['totalScoreX10'], `totalScoreX10 must equal the stage total ${declaredTotalX10}`);
    }
    if (score.totalShotCount !== recordedShotCount) {
      check.issue(['totalShotCount'], `totalShotCount must equal the recorded shot count ${recordedShotCount}`);
    }
    if (score.resultProjection) {
      if (score.acc !== 'DECIMAL') {
        check.issue(['acc'], 'HIT_MISS result projection requires DECIMAL source scoring');
      }
      if (score.sourceTotalScoreX10 !== declaredSourceTotalX10) {
        check.issue(
          ['sourceTotalScoreX10'],
          `sourceTotalScoreX10 must equal the source stage total ${declaredSourceTotalX10}`,
        );
      }
    }
  });

export type LaneScorePayload = z.infer<typeof LaneScorePayloadSchema>;

type ScorePath = Array<string | number>;
type Series = z.infer<typeof SeriesScoreSchema>;
type Projection = z.infer<typeof HitMissResultProjectionSchema>;

interface ScoreCheck {
  readonly acc: LaneScorePayload['acc'];
  readonly projection: Projection | undefined;
  readonly issue: (path: ScorePath, message: string) => void;
}

/** Sum declared series totals even after a failed check. Source totals roll up from series at both levels. */
function checkStage(check: ScoreCheck, stage: LaneScorePayload['stages'][number], path: ScorePath) {
  const seriesIndices = new Set<number>();
  let seriesTotalX10 = 0;
  let sourceTotalX10 = 0;
  let shotCount = 0;
  stage.series.forEach((series, seriesPosition) => {
    const seriesPath = [...path, 'series', seriesPosition];
    if (seriesIndices.has(series.seriesIndex)) {
      check.issue([...seriesPath, 'seriesIndex'], `Duplicate seriesIndex ${series.seriesIndex}`);
    }
    seriesIndices.add(series.seriesIndex);
    checkSeries(check, series, seriesPath);
    if (check.projection) {
      sourceTotalX10 += checkProjection(check.issue, check.projection, series, seriesPath);
    }
    seriesTotalX10 += series.seriesTotalX10;
    shotCount += series.shots.length;
  });

  if (stage.stageTotalX10 !== seriesTotalX10) {
    check.issue([...path, 'stageTotalX10'], `stageTotalX10 must equal the series total ${seriesTotalX10}`);
  }
  if (check.projection && stage.sourceStageTotalX10 !== sourceTotalX10) {
    check.issue(
      [...path, 'sourceStageTotalX10'],
      `sourceStageTotalX10 must equal the source series total ${sourceTotalX10}`,
    );
  }
  return { sourceTotalX10, shotCount };
}

function checkSeries({ acc, issue }: ScoreCheck, series: Series, path: ScorePath): void {
  const shotTotalX10 = series.shots.reduce((sum, shot) => sum + shot, 0);
  if (series.seriesTotalX10 !== shotTotalX10) {
    issue([...path, 'seriesTotalX10'], `seriesTotalX10 must equal the shot total ${shotTotalX10}`);
  }
  if (acc === 'RING') {
    series.shots.forEach((shot, position) => {
      if (shot % 10 !== 0) {
        issue([...path, 'shots', position], 'RING shot scores must be whole points in x10 representation');
      }
    });
  }
}

/** Only a series with both source fields contributes to the stage and overall source totals. */
function checkProjection(issue: ScoreCheck['issue'], projection: Projection, series: Series, path: ScorePath): number {
  const { sourceShotsX10, sourceSeriesTotalX10 } = series;
  if (!sourceShotsX10 || sourceSeriesTotalX10 === undefined) {
    issue(path, 'Projected score series must preserve its source shots and total');
    return 0;
  }
  if (sourceShotsX10.length !== series.shots.length) {
    issue([...path, 'sourceShotsX10'], 'sourceShotsX10 must contain one value for every result shot');
  }
  const sourceShotTotalX10 = sourceShotsX10.reduce((sum, shot) => sum + shot, 0);
  if (sourceSeriesTotalX10 !== sourceShotTotalX10) {
    issue(
      [...path, 'sourceSeriesTotalX10'],
      `sourceSeriesTotalX10 must equal the source shot total ${sourceShotTotalX10}`,
    );
  }
  series.shots.forEach((shot, position) => {
    const sourceShot = sourceShotsX10[position];
    if (sourceShot === undefined) return;
    const expected = sourceShot >= projection.hitThresholdX10 ? projection.hitValueX10 : projection.missValueX10;
    if (shot !== expected) {
      issue([...path, 'shots', position], `Projected shot must equal ${expected} for source score ${sourceShot}`);
    }
  });
  return sourceSeriesTotalX10;
}
