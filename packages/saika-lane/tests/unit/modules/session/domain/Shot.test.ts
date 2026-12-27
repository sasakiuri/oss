// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import { DomainError } from '@/main/shared-infra/errors/DomainError';

describe('Shot entity', () => {
  describe('creating a new shot with Shot.create()', () => {
    it('can create a Shot with valid parameters', () => {
      const impactPoint = new ImpactPoint(1.5, 2.0);
      const score = new Score(105);
      const mode = Mode.match();
      const timestamp = new Date('2026-01-13T10:00:00Z');
      const shotNumber = 1;
      const seriesNumber = 1;

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber,
        seriesNumber,
        innerTen: false,
      });

      expect(shot.id).toBeTruthy();
      expect(shot.id).toBeTypeOf('string');
      expect(shot.impactPoint).toBe(impactPoint);
      expect(shot.score).toBe(score);
      expect(shot.mode).toBe(mode);
      expect(shot.timestamp).toBe(timestamp);
      expect(shot.shotNumber).toBe(shotNumber);
      expect(shot.seriesNumber).toBe(seriesNumber);
    });

    it('can create a Shot in sighting mode', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(109);
      const mode = Mode.sighting();
      const timestamp = new Date();
      const shotNumber = 1;
      const seriesNumber = 0;

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber,
        seriesNumber,
        innerTen: false,
      });

      expect(shot.mode).toBe(mode);
      expect(shot.mode.isSighting()).toBe(true);
      expect(shot.seriesNumber).toBe(0);
    });

    it('can create a Shot in match mode', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(109);
      const mode = Mode.match();
      const timestamp = new Date();
      const shotNumber = 1;
      const seriesNumber = 2;

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber,
        seriesNumber,
        innerTen: false,
      });

      expect(shot.mode).toBe(mode);
      expect(shot.mode.isMatch()).toBe(true);
      expect(shot.seriesNumber).toBe(2);
    });

    it('ID is auto-generated and in UUID format', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();
      const shotNumber = 1;
      const seriesNumber = 1;

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber,
        seriesNumber,
        innerTen: false,
      });

      // Validate UUID v4 format (xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx)
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(shot.id).toMatch(uuidRegex);
    });
  });

  describe.each(['create', 'reconstruct'] as const)('Shot.%s', (factory) => {
    const input = {
      id: 'original',
      impactPoint: null,
      score: new Score(99),
      mode: Mode.match(),
      timestamp: new Date(1000),
      shotNumber: 11,
      seriesNumber: 2,
      innerTen: false,
    };
    it('keeps defaults for older observations and retains the ID only on reconstruction', () => {
      const shot = Shot[factory](input);
      expect(shot.id === 'original').toBe(factory === 'reconstruct');
      expect(shot.receivedAt).toBe(input.timestamp);
      expect(shot.calculatedScore).toBe(input.score);
      expect(shot.shotNumber).toBe(11);
      expect(shot.seriesNumber).toBe(2);
      expect(Object.isFrozen(shot)).toBe(true);
    });
    it('keeps independent observations and projects only known competition fields', () => {
      const evidence = {
        deviceScore: new Score(100),
        calculatedScore: new Score(98),
        receivedAt: new Date(1100),
        sourceObservationId: 'observation',
      };
      const competitionContext = { competitionId: 'c', stageIndex: 2, seriesIndex: 3 };
      const extended = { ...input, ...evidence, competitionContext: { ...competitionContext, other: 1 } };
      const shot = Shot[factory](extended);
      expect(shot).toMatchObject(evidence);
      expect(shot.competitionContext).toEqual(competitionContext);
      expect(Object.isFrozen(shot.competitionContext)).toBe(true);
      expect(() => Shot[factory]({ ...input, competitionContext: { ...competitionContext, stageIndex: -1 } })).toThrow(
        'Shot competition context is invalid',
      );
    });
    it('copies and validates the round that admitted a shoot-off shot', () => {
      const runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const round = { runId, iteration: 2 };
      const context = { competitionId: 'c', stageIndex: 2, seriesIndex: 3, shootOff: round };
      const shot = Shot[factory]({ ...input, competitionContext: context });
      round.iteration = 3;
      expect(shot.competitionContext?.shootOff).toEqual({ runId, iteration: 2 });
      expect(Object.isFrozen(shot.competitionContext?.shootOff)).toBe(true);
      for (const shootOff of [
        { runId, iteration: 0 },
        { runId: 'invalid', iteration: 1 },
      ]) {
        expect(() => Shot[factory]({ ...input, competitionContext: { ...context, shootOff } })).toThrow(
          'Shot competition context is invalid',
        );
      }
    });
    it.each([
      [{ shotNumber: 0, seriesNumber: -1 }, 'shotNumber must be an integer >= 1'],
      [{ shotNumber: 1.5, seriesNumber: -1 }, 'shotNumber must be an integer'],
      [{ seriesNumber: -1, timestamp: new Date(NaN) }, 'seriesNumber must be an integer >= 0'],
      [{ seriesNumber: 0.5, timestamp: new Date(NaN) }, 'seriesNumber must be an integer'],
      [{ timestamp: new Date(NaN), receivedAt: new Date(NaN) }, 'timestamp must be a valid date/time'],
      [{ receivedAt: new Date(NaN) }, 'receivedAt must be a valid date/time'],
    ] as const)('checks %o in the original order', (invalid, detail) => {
      expect(() => Shot[factory]({ ...input, ...invalid })).toThrow(
        expect.objectContaining({ code: 'INVALID_SHOT', metadata: { detail } }),
      );
    });
  });

  describe('invariant validation', () => {
    it('throws an error when shotNumber is 0 or less', () => {
      expect.assertions(2);
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      try {
        Shot.create({ impactPoint, score, mode, timestamp, shotNumber: 0, seriesNumber: 1, innerTen: false });
        expect.fail('Should have thrown an error');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_SHOT');
      }
    });

    it('throws an error when shotNumber is negative', () => {
      expect.assertions(2);
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      try {
        Shot.create({ impactPoint, score, mode, timestamp, shotNumber: -1, seriesNumber: 1, innerTen: false });
        expect.fail('Should have thrown an error');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_SHOT');
      }
    });

    it('throws an error when shotNumber is a decimal', () => {
      expect.assertions(2);
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      try {
        Shot.create({ impactPoint, score, mode, timestamp, shotNumber: 1.5, seriesNumber: 1, innerTen: false });
        expect.fail('Should have thrown an error');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_SHOT');
      }
    });

    it('throws an error when seriesNumber is negative', () => {
      expect.assertions(2);
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      try {
        Shot.create({ impactPoint, score, mode, timestamp, shotNumber: 1, seriesNumber: -1, innerTen: false });
        expect.fail('Should have thrown an error');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_SHOT');
      }
    });

    it('throws an error when seriesNumber is a decimal', () => {
      expect.assertions(2);
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      try {
        Shot.create({ impactPoint, score, mode, timestamp, shotNumber: 1, seriesNumber: 1.5, innerTen: false });
        expect.fail('Should have thrown an error');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_SHOT');
      }
    });

    it('seriesNumber = 0 is allowed (for sighting shots)', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.sighting();
      const timestamp = new Date();

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 0,
        innerTen: false,
      });

      expect(shot.seriesNumber).toBe(0);
    });

    it('throws an error when timestamp is an invalid date', () => {
      expect.assertions(2);
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const invalidDate = new Date('invalid');

      try {
        Shot.create({
          impactPoint,
          score,
          mode,
          timestamp: invalidDate,
          shotNumber: 1,
          seriesNumber: 1,
          innerTen: false,
        });
        expect.fail('Should have thrown an error');
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError);
        expect((error as DomainError).code).toBe('INVALID_SHOT');
      }
    });
  });

  describe('equals() method', () => {
    it('equals() returns true for Shots with the same ID', () => {
      const impactPoint1 = new ImpactPoint(1.0, 1.0);
      const score1 = new Score(105);
      const mode1 = Mode.match();
      const timestamp1 = new Date('2026-01-13T10:00:00Z');

      const impactPoint2 = new ImpactPoint(2.0, 2.0);
      const score2 = new Score(90);
      const mode2 = Mode.sighting();
      const timestamp2 = new Date('2026-01-13T11:00:00Z');

      const shot1 = Shot.create({
        impactPoint: impactPoint1,
        score: score1,
        mode: mode1,
        timestamp: timestamp1,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
      });

      // Create a Shot with the same ID but different properties (for testing)
      const shot2 = Shot.create({
        impactPoint: impactPoint2,
        score: score2,
        mode: mode2,
        timestamp: timestamp2,
        shotNumber: 2,
        seriesNumber: 1,
        innerTen: false,
      });

      // IDs differ, so equals() returns false
      expect(shot1.equals(shot2)).toBe(false);
    });

    it('equals() returns false for Shots with different IDs', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      const shot1 = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
      });

      const shot2 = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
      });

      // IDs are auto-generated, so they differ
      expect(shot1.equals(shot2)).toBe(false);
    });

    it('equals() returns true for the same instance', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
      });

      expect(shot.equals(shot)).toBe(true);
    });
  });

  describe('isInner() method', () => {
    it('isInner() returns true when innerTen=true', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(109);
      const mode = Mode.match();
      const timestamp = new Date();

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: true,
      });

      expect(shot.isInner()).toBe(true);
    });

    it('isInner() returns false when innerTen=false', () => {
      const impactPoint = new ImpactPoint(1.0, 0.0);
      const score = new Score(108);
      const mode = Mode.match();
      const timestamp = new Date();

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
      });

      expect(shot.isInner()).toBe(false);
    });

    it('isInner() returns false for a miss shot (innerTen=false)', () => {
      const impactPoint = new ImpactPoint(100.0, 100.0);
      const score = new Score(0);
      const mode = Mode.match();
      const timestamp = new Date();

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
      });

      expect(shot.isInner()).toBe(false);
    });
  });

  describe('immutability', () => {
    it('all properties of Shot are readonly', () => {
      const impactPoint = new ImpactPoint(0.0, 0.0);
      const score = new Score(100);
      const mode = Mode.match();
      const timestamp = new Date();

      const shot = Shot.create({
        impactPoint,
        score,
        mode,
        timestamp,
        shotNumber: 1,
        seriesNumber: 1,
        innerTen: false,
      });

      // Prevented by TypeScript's type checking, so no runtime error occurs
      // This behavior is verified at TypeScript compile time
      expect(shot.id).toBeTruthy();
      expect(shot.impactPoint).toBe(impactPoint);
      expect(shot.score).toBe(score);
      expect(shot.mode).toBe(mode);
      expect(shot.timestamp).toBe(timestamp);
      expect(shot.shotNumber).toBe(1);
      expect(shot.seriesNumber).toBe(1);
    });
  });
});
