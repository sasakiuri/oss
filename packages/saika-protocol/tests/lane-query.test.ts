// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  LANE_QUERY_RESULT_SCHEMAS,
  LaneQueryCompetitionStateRequestSchema,
  LaneQueryErrorResponseSchema,
  LaneQueryRequestSchema,
  LaneQueryResponseSchema,
  LaneQueryScoreRequestSchema,
  LaneQueryShotListRequestSchema,
  LaneQuerySuccessResponseSchema,
  LaneScoreResultSchema,
  LaneShotListResultSchema,
} from '../src/LaneQuery';

const VALID_UUID = '550e8400-e29b-41d4-a716-446655440000';
const VALID_DATETIME = '2026-02-24T00:00:00Z';

describe('Lane query', () => {
  describe('LaneQueryShotListRequestSchema', () => {
    it('valid with all parameters specified', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-shot-list' as const,
        params: {
          sessionId: VALID_UUID,
          stageIndex: 1,
          seriesIndex: 2,
          matchOnly: true,
        },
      };
      const result = LaneQueryShotListRequestSchema.parse(input);
      expect(result.method).toBe('get-shot-list');
      expect(result.params.matchOnly).toBe(true);
    });

    it('valid with optional parameters omitted (matchOnly defaults to false)', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-shot-list' as const,
        params: { sessionId: VALID_UUID },
      };
      const result = LaneQueryShotListRequestSchema.parse(input);
      expect(result.params.matchOnly).toBe(false);
      expect(result.params.stageIndex).toBeUndefined();
      expect(result.params.seriesIndex).toBeUndefined();
    });

    it('fails when requestId is not a UUID', () => {
      const input = {
        requestId: 'not-a-uuid',
        method: 'get-shot-list' as const,
        params: { sessionId: VALID_UUID },
      };
      expect(() => LaneQueryShotListRequestSchema.parse(input)).toThrow();
    });

    it('fails when sessionId is not a UUID', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-shot-list' as const,
        params: { sessionId: 'invalid' },
      };
      expect(() => LaneQueryShotListRequestSchema.parse(input)).toThrow();
    });

    it('fails when stageIndex is negative', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-shot-list' as const,
        params: { sessionId: VALID_UUID, stageIndex: -1 },
      };
      expect(() => LaneQueryShotListRequestSchema.parse(input)).toThrow();
    });

    it('fails when seriesIndex is a decimal', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-shot-list' as const,
        params: { sessionId: VALID_UUID, seriesIndex: 1.5 },
      };
      expect(() => LaneQueryShotListRequestSchema.parse(input)).toThrow();
    });
  });

  describe('LaneQueryScoreRequestSchema', () => {
    it('parses valid input', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score' as const,
        params: { sessionId: VALID_UUID },
      };
      const result = LaneQueryScoreRequestSchema.parse(input);
      expect(result.method).toBe('get-score');
      expect(result.params.sessionId).toBe(VALID_UUID);
    });

    it('fails when params is empty', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score' as const,
        params: {},
      };
      expect(() => LaneQueryScoreRequestSchema.parse(input)).toThrow();
    });
  });

  describe('LaneQueryCompetitionStateRequestSchema', () => {
    it('parses valid input', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-competition-state' as const,
        params: {},
      };
      const result = LaneQueryCompetitionStateRequestSchema.parse(input);
      expect(result.method).toBe('get-competition-state');
    });

    it('fails when requestId is missing', () => {
      const input = {
        method: 'get-competition-state' as const,
        params: {},
      };
      expect(() => LaneQueryCompetitionStateRequestSchema.parse(input)).toThrow();
    });
  });

  describe('LaneQueryRequestSchema (discriminated union)', () => {
    it('selects correct schema for get-shot-list method', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-shot-list' as const,
        params: { sessionId: VALID_UUID },
      };
      const result = LaneQueryRequestSchema.parse(input);
      expect(result.method).toBe('get-shot-list');
    });

    it('selects correct schema for get-score method', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score' as const,
        params: { sessionId: VALID_UUID },
      };
      const result = LaneQueryRequestSchema.parse(input);
      expect(result.method).toBe('get-score');
    });

    it('selects correct schema for get-competition-state method', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-competition-state' as const,
        params: {},
      };
      const result = LaneQueryRequestSchema.parse(input);
      expect(result.method).toBe('get-competition-state');
    });

    it('fails for unknown method', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'unknown-method',
        params: {},
      };
      expect(() => LaneQueryRequestSchema.parse(input)).toThrow();
    });

    it('fails when method field is missing', () => {
      const input = {
        requestId: VALID_UUID,
        params: {},
      };
      expect(() => LaneQueryRequestSchema.parse(input)).toThrow();
    });
  });

  describe('LaneQuerySuccessResponseSchema', () => {
    const score = {
      sessionId: VALID_UUID,
      totalScore: 980,
      seriesScores: [980],
      shotCount: 10,
      discipline: 'AIR_RIFLE_10M',
      mode: 'MATCH',
    };

    it('parses a response with the result of its method', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: true as const,
        result: score,
        respondedAt: VALID_DATETIME,
      };
      const result = LaneQuerySuccessResponseSchema.parse(input);
      expect(result.ok).toBe(true);
      expect(result.result).toEqual(score);
    });

    it('rejects a result that is not the result of its method', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: true as const,
        result: { totalScore: 100 },
        respondedAt: VALID_DATETIME,
      };
      expect(() => LaneQuerySuccessResponseSchema.parse(input)).toThrow();
      expect(() => LaneQuerySuccessResponseSchema.parse({ ...input, result: null })).toThrow();
    });

    it('should fail with ok: false', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: false,
        result: score,
        respondedAt: VALID_DATETIME,
      };
      expect(() => LaneQuerySuccessResponseSchema.parse(input)).toThrow();
    });
  });

  describe('LaneQueryErrorResponseSchema', () => {
    it('should parse a valid error response', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: false as const,
        error: { code: 'NOT_FOUND', message: 'Session not found' },
        respondedAt: VALID_DATETIME,
      };
      const result = LaneQueryErrorResponseSchema.parse(input);
      expect(result.ok).toBe(false);
      expect(result.error.code).toBe('NOT_FOUND');
    });

    it('should fail when error.code is missing', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: false as const,
        error: { message: 'error' },
        respondedAt: VALID_DATETIME,
      };
      expect(() => LaneQueryErrorResponseSchema.parse(input)).toThrow();
    });

    it('should fail when error.message is missing', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: false as const,
        error: { code: 'ERR' },
        respondedAt: VALID_DATETIME,
      };
      expect(() => LaneQueryErrorResponseSchema.parse(input)).toThrow();
    });
  });

  describe('LaneQueryResponseSchema (union)', () => {
    it('should accept a success response', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: true as const,
        result: {
          sessionId: VALID_UUID,
          totalScore: 0,
          seriesScores: [],
          shotCount: 0,
          discipline: 'PISTOL_25M',
          mode: 'SIGHTING',
        },
        respondedAt: VALID_DATETIME,
      };
      const result = LaneQueryResponseSchema.parse(input);
      expect(result.ok).toBe(true);
    });

    it('should accept an error response', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: false as const,
        error: { code: 'INTERNAL', message: 'Something went wrong' },
        respondedAt: VALID_DATETIME,
      };
      const result = LaneQueryResponseSchema.parse(input);
      expect(result.ok).toBe(false);
    });

    it('should fail when respondedAt is an invalid datetime', () => {
      const input = {
        requestId: VALID_UUID,
        method: 'get-score',
        ok: true as const,
        result: {},
        respondedAt: 'not-a-datetime',
      };
      expect(() => LaneQueryResponseSchema.parse(input)).toThrow();
    });
  });

  describe('results', () => {
    it('names one result schema for each request method', () => {
      expect(Object.keys(LANE_QUERY_RESULT_SCHEMAS)).toEqual(
        LaneQueryRequestSchema.options.map((option) => option.shape.method.value),
      );
    });

    it('leaves out the keys a result schema does not list and sends the listed keys in schema order', () => {
      const parsed = LaneScoreResultSchema.parse({
        mode: 'MATCH',
        discipline: 'AIR_PISTOL_10M',
        shotCount: 1,
        seriesScores: [95],
        totalScore: 95,
        sessionId: VALID_UUID,
        laneOnly: true,
      });
      expect(JSON.stringify(parsed)).toBe(
        `{"sessionId":"${VALID_UUID}","totalScore":95,"seriesScores":[95],"shotCount":1,"discipline":"AIR_PISTOL_10M","mode":"MATCH"}`,
      );
    });

    it('keeps the observed mode of a shot and the stored phase of a nullified extra', () => {
      const parsed = LaneShotListResultSchema.parse({
        sessionId: VALID_UUID,
        shots: [
          {
            id: 'shot',
            shotNumber: 1,
            seriesNumber: 1,
            x: null,
            y: null,
            score: 0,
            innerTen: false,
            timestamp: VALID_DATETIME,
            mode: 'MATCH',
            isRecorded: true,
            receivedAt: VALID_DATETIME,
            reportedMode: null,
            competitionContext: { competitionId: 'c', stageIndex: 1, seriesIndex: 0, athleteModeObserved: true },
          },
        ],
        nullifiedExtras: [
          {
            id: 'extra',
            receivedAt: VALID_DATETIME,
            deviceScoreX10: null,
            reportedMode: 'SIGHTING',
            detail: null,
            previousPositionLabel: 'previous Prone position',
            competitionContext: {
              competitionId: 'c',
              phase: 'ACTIVE',
              stageIndex: 1,
              seriesIndex: 1,
              stageScored: true,
            },
          },
        ],
      });
      expect(parsed.shots[0]!.competitionContext?.athleteModeObserved).toBe(true);
      expect(parsed.nullifiedExtras[0]!.competitionContext).toMatchObject({ phase: 'ACTIVE', stageScored: true });
    });
  });
});
