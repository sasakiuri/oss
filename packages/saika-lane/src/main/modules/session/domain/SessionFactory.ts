// SPDX-License-Identifier: Apache-2.0
/** Converts sessions to and from their stored form; Session.create() creates new sessions. */

import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import { Discipline } from './Discipline';
import { ImpactPoint } from './ImpactPoint';
import { Mode } from './Mode';
import { Score } from './Score';
import { Series } from './Series';
import { Session } from './Session';
import type { SessionStorageData } from './SessionStorageSchema';
import { Shot } from './Shot';

/** Stored totals remain part of the transfer format. Only the series layout is needed for restoration. */
type SessionRestoreData = Omit<SessionStorageData, 'series'> & {
  series: ReadonlyArray<Pick<SessionStorageData['series'][number], 'seriesNumber' | 'maxShots'>>;
};

export class SessionFactory {
  /** The stored form `fromStorageData` reads back. A field without a value is left undefined. */
  static toStorageData(session: Session): SessionStorageData {
    return {
      id: session.id,
      discipline: session.discipline.value,
      mode: session.mode.value,
      startedAt: session.startedAt.toISOString(),
      finishedAt: session.finishedAt?.toISOString() ?? null,
      scoringMode: session.scoringMode,
      series: session.series.map((series) => ({
        seriesNumber: series.seriesNumber,
        totalScore: series.total,
        maxShots: series.maxShots,
      })),
      allShots: session.allShots.map((shot) => ({
        id: shot.id,
        shotNumber: shot.shotNumber,
        impactPoint: shot.impactPoint ? { x: shot.impactPoint.x, y: shot.impactPoint.y } : null,
        score: shot.score.value,
        innerTen: shot.innerTen,
        timestamp: shot.timestamp.toISOString(),
        seriesNumber: shot.seriesNumber,
        mode: shot.mode.value,
        ...(shot.deviceScore ? { deviceScore: shot.deviceScore.value } : {}),
        calculatedScore: shot.calculatedScore.value,
        receivedAt: shot.receivedAt.toISOString(),
        ...(shot.competitionContext ? { competitionContext: shot.competitionContext } : {}),
        ...(shot.sourceObservationId ? { sourceObservationId: shot.sourceObservationId } : {}),
        ...(shot.targetProfileId ? { targetProfileId: shot.targetProfileId } : {}),
        ...(shot.scoringGaugeProfileId ? { scoringGaugeProfileId: shot.scoringGaugeProfileId } : {}),
      })),
    };
  }

  static fromStorageData(data: SessionRestoreData): Session {
    const discipline = Discipline.fromValue(data.discipline);

    const mode = Mode.fromValue(data.mode);

    const matchShots = new Map<number, SessionStorageData['allShots']>();
    for (const shot of data.allShots) {
      if (shot.mode !== 'MATCH') continue;
      const shots = matchShots.get(shot.seriesNumber);
      if (shots) shots.push(shot);
      else matchShots.set(shot.seriesNumber, [shot]);
    }

    const reconstructedSeries: Series[] = [];
    for (const seriesData of data.series) {
      const seriesShots = matchShots.get(seriesData.seriesNumber) ?? [];
      seriesShots.sort((a, b) => a.shotNumber - b.shotNumber);
      let series = Series.create(seriesData.seriesNumber, seriesData.maxShots ?? 10);
      for (const shotData of seriesShots) {
        series = series.addScore(new Score(shotData.score));
      }
      reconstructedSeries.push(series);
    }

    if (reconstructedSeries.length === 0) {
      if (matchShots.size > 0) {
        throw ErrorCatalog.createError('INVALID_SESSION_STATE', {
          detail: 'Series is empty but match shots exist. Data may be corrupted.',
        });
      }
      // A session with no match shots still needs an initial series.
      reconstructedSeries.push(Series.create(1));
    }

    const allShots = data.allShots.map((shotData) => {
      const impactPoint =
        shotData.impactPoint !== null ? new ImpactPoint(shotData.impactPoint.x, shotData.impactPoint.y) : null;
      const score = new Score(shotData.score);
      const shotMode = Mode.fromValue(shotData.mode);
      const timestamp = new Date(shotData.timestamp);
      const deviceScore = shotData.deviceScore !== undefined ? new Score(shotData.deviceScore) : undefined;
      const calculatedScore =
        shotData.calculatedScore !== undefined ? new Score(shotData.calculatedScore) : new Score(shotData.score);

      return Shot.reconstruct({
        id: shotData.id,
        impactPoint,
        score,
        mode: shotMode,
        timestamp,
        shotNumber: shotData.shotNumber,
        seriesNumber: shotData.seriesNumber,
        innerTen: shotData.innerTen,
        deviceScore,
        calculatedScore,
        receivedAt: shotData.receivedAt ? new Date(shotData.receivedAt) : timestamp,
        sourceObservationId: shotData.sourceObservationId,
        targetProfileId: shotData.targetProfileId,
        scoringGaugeProfileId: shotData.scoringGaugeProfileId,
        competitionContext: shotData.competitionContext,
      });
    });

    const startedAt = new Date(data.startedAt);
    const finishedAt = data.finishedAt ? new Date(data.finishedAt) : null;

    return Session.reconstruct({
      id: data.id,
      discipline,
      mode,
      series: reconstructedSeries,
      allShots,
      startedAt,
      finishedAt,
      scoringMode: data.scoringMode ?? 'DECIMAL',
    });
  }
}
