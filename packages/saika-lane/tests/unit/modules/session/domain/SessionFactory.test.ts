// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Series } from '@/main/modules/session/domain/Series';
import { Session } from '@/main/modules/session/domain/Session';
import { SessionFactory } from '@/main/modules/session/domain/SessionFactory';
import { parseSessionStorageData, type SessionStorageData } from '@/main/modules/session/domain/SessionStorageSchema';

import {
  shotWithEveryField,
  shotWithoutOptionalFields,
  shotWithZeroDeviceScore,
} from '../../../../helpers/storedShots';

describe('SessionFactory', () => {
  describe('fromStorageData()', () => {
    it('restoring from storage data with empty series array supplements the initial series', () => {
      const data: SessionStorageData = {
        id: 'test-session-id',
        discipline: 'AIR_RIFLE_10M',
        mode: 'SIGHTING',
        series: [],
        allShots: [],
        startedAt: new Date().toISOString(),
        finishedAt: null,
        scoringMode: 'DECIMAL',
      };

      const session = SessionFactory.fromStorageData(data);

      expect(session.series).toHaveLength(1);
      expect(session.series[0]?.seriesNumber).toBe(1);
    });

    it('empty series + MATCH shots present causes INVALID_SESSION_STATE error', () => {
      const data: SessionStorageData = {
        id: 'test-session-id',
        discipline: 'AIR_RIFLE_10M',
        mode: 'MATCH',
        series: [],
        allShots: [
          {
            id: 'shot-1',
            shotNumber: 1,
            impactPoint: { x: 1.0, y: 1.0 },
            score: 100,
            innerTen: false,
            timestamp: new Date().toISOString(),
            seriesNumber: 1,
            mode: 'MATCH',
          },
        ],
        startedAt: new Date().toISOString(),
        finishedAt: null,
        scoringMode: 'DECIMAL',
      };

      expect(() => SessionFactory.fromStorageData(data)).toThrow(
        expect.objectContaining({
          code: 'INVALID_SESSION_STATE',
        }),
      );
    });

    it('empty series + sighting shots only supplements the initial series', () => {
      const data: SessionStorageData = {
        id: 'test-session-id',
        discipline: 'AIR_RIFLE_10M',
        mode: 'SIGHTING',
        series: [],
        allShots: [
          {
            id: 'shot-1',
            shotNumber: 1,
            impactPoint: { x: 1.0, y: 1.0 },
            score: 100,
            innerTen: false,
            timestamp: new Date().toISOString(),
            seriesNumber: 0,
            mode: 'SIGHTING',
          },
        ],
        startedAt: new Date().toISOString(),
        finishedAt: null,
        scoringMode: 'DECIMAL',
      };

      const session = SessionFactory.fromStorageData(data);

      expect(session.series).toHaveLength(1);
      expect(session.series[0]?.seriesNumber).toBe(1);
    });

    it('scores only match shots in firing order without reordering the stored history', () => {
      const first = {
        id: 'first',
        shotNumber: 1,
        impactPoint: null,
        score: 95,
        innerTen: false,
        timestamp: '2026-12-17T01:00:00.000Z',
        seriesNumber: 1,
        mode: 'MATCH' as const,
      };
      const data: SessionStorageData = {
        id: 'test-session-id',
        discipline: 'AIR_RIFLE_10M',
        mode: 'MATCH',
        startedAt: first.timestamp,
        finishedAt: null,
        allShots: [
          { ...first, id: 'last', shotNumber: 3, score: 102 },
          { ...first, id: 'sighting', shotNumber: 2, mode: 'SIGHTING' },
          first,
        ],
        series: [{ seriesNumber: 1, totalScore: 500, maxShots: 0 }],
      };
      const session = SessionFactory.fromStorageData(data);
      expect(session.series[0]!.scores.map((score) => score.value)).toEqual([95, 102]);
      expect(session.series[0]!.total).toBe(197);
      expect(session.series[0]!.maxShots).toBe(0);
      expect(session.allShots.map((shot) => shot.shotNumber)).toEqual([3, 2, 1]);
      expect(() =>
        SessionFactory.fromStorageData({ ...data, series: data.series.map((series) => ({ ...series, maxShots: 1 })) }),
      ).toThrow(expect.objectContaining({ code: 'INVALID_SERIES' }));
      expect(() => SessionFactory.fromStorageData({ ...data, series: [...data.series, ...data.series] })).toThrow(
        expect.objectContaining({ code: 'INVALID_SESSION_STATE' }),
      );
    });

    it('restores normally from storage data that contains series', () => {
      const data: SessionStorageData = {
        id: 'test-session-id',
        discipline: 'AIR_RIFLE_10M',
        mode: 'MATCH',
        series: [
          { seriesNumber: 1, totalScore: 0, maxShots: 10 },
          { seriesNumber: 2, totalScore: 500, maxShots: 10 },
        ],
        allShots: [
          {
            id: 'shot-1',
            shotNumber: 1,
            impactPoint: { x: 1.0, y: 1.0 },
            score: 100,
            innerTen: false,
            timestamp: new Date().toISOString(),
            seriesNumber: 2,
            mode: 'MATCH',
          },
        ],
        startedAt: new Date().toISOString(),
        finishedAt: null,
        scoringMode: 'DECIMAL',
      };

      const session = SessionFactory.fromStorageData(data);

      expect(session.series).toHaveLength(2);
      expect(session.series[0]?.seriesNumber).toBe(1);
      expect(session.series[1]?.seriesNumber).toBe(2);
      expect(session.series[1]?.total).toBe(100);
    });
  });

  describe('toStorageData()', () => {
    it('writes the stored form fromStorageData rebuilds the same session from', () => {
      const session = Session.reconstruct({
        id: 'session-stored',
        discipline: Discipline.airRifle10m(),
        mode: Mode.match(),
        series: [Series.create(1).addScore(new Score(0)).addScore(new Score(98))],
        allShots: [shotWithEveryField(), shotWithoutOptionalFields(), shotWithZeroDeviceScore()],
        startedAt: new Date('2026-12-17T01:00:00.000Z'),
        finishedAt: new Date('2026-12-17T02:00:00.000Z'),
        scoringMode: 'RING',
      });

      const stored = SessionFactory.toStorageData(session);

      expect(parseSessionStorageData(stored)).toEqual(stored);
      expect(SessionFactory.fromStorageData(stored)).toEqual(session);
      expect(Object.keys(stored.allShots[1]!)).not.toContain('deviceScore');
    });
  });
});
