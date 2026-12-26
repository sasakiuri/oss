// SPDX-License-Identifier: Apache-2.0
import { assert, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RecordShotInput } from '@/main/modules/session';
import { createRecordShotHandler } from '@/main/modules/session/application/handlers/RecordShotHandler';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Score } from '@/main/modules/session/domain/Score';
import { ScoreCalculationService } from '@/main/modules/session/domain/ScoreCalculationService';
import { ScoreDiscrepancyDetector } from '@/main/modules/session/domain/ScoreDiscrepancyDetector';
import { Session } from '@/main/modules/session/domain/Session';
import { ScoreCalculationServiceImpl } from '@/main/modules/session/infra/ScoreCalculationServiceImpl';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { createMockSessionRepository } from '../../../../../helpers/mockDependencies';

// Mock getLogger
const mockLogger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

describe('createRecordShotHandler', () => {
  let handler: CommandHandler<RecordShotInput>;
  let mockSessionRepository: ISessionRepository;
  let mockEventBus: IEventBus;
  let mockScoreService: ScoreCalculationService;
  const calculateScore = vi.fn<(point: ImpactPoint) => Score>();
  let mockDiscrepancyDetector: ScoreDiscrepancyDetector;
  let testSession: Session;

  beforeEach(() => {
    mockLogger.warn.mockClear();
    mockLogger.error.mockClear();

    mockSessionRepository = createMockSessionRepository('unconfigured');

    mockEventBus = {
      emit: vi.fn(),
      on: vi.fn(() => vi.fn()),
    };

    calculateScore.mockReset();
    const designs = new ScoreCalculationServiceImpl();
    mockScoreService = {
      getTargetDesign: vi.fn<ScoreCalculationService['getTargetDesign']>((...args) => {
        const design = designs.getTargetDesign(...args);
        return {
          profileId: design.profileId,
          scoringGaugeProfileId: design.scoringGaugeProfileId,
          calculateScore,
          isInnerTen: (point) => design.isInnerTen(point),
        };
      }),
    };

    mockDiscrepancyDetector = {
      detect: vi.fn(),
    } as unknown as ScoreDiscrepancyDetector;

    testSession = Session.create(Discipline.airRifle10m());

    handler = createRecordShotHandler(
      mockSessionRepository,
      mockScoreService,
      mockEventBus,
      mockDiscrepancyDetector,
      vi.fn().mockResolvedValue(undefined),
    );
  });

  describe('25m scoring evidence', () => {
    const targetProfileId = 'ISSF_PISTOL_25M_PRECISION_2026';
    const scoringGaugeProfileId = 'ISSF_CENTER_FIRE_9_65_2026';
    beforeEach(() => {
      testSession = Session.create(Discipline.pistol25m());
      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      handler = createRecordShotHandler(
        mockSessionRepository,
        new ScoreCalculationServiceImpl(),
        mockEventBus,
        mockDiscrepancyDetector,
        vi.fn().mockResolvedValue(undefined),
      );
    });

    it.each([
      { radius: 0, score: 100, innerTen: true },
      { radius: 17, score: 100, innerTen: true },
      { radius: 18, score: 100, innerTen: false },
      { radius: null, score: 0, innerTen: false },
    ])('records the selected gauge and the inner ten at radius $radius', async ({ radius, score, innerTen }) => {
      const impactPoint = radius === null ? null : new ImpactPoint(radius, 0);
      await handler({
        sessionId: testSession.id,
        timestamp: new Date(),
        impactPoint,
        targetProfileId,
        scoringGaugeProfileId,
      });
      expect(vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![1]).toMatchObject({
        targetProfileId,
        scoringGaugeProfileId,
        calculatedScore: { value: score },
        score: { value: score },
        innerTen,
      });
    });

    it('validates device scores on misses before judging a mismatched target', async () => {
      const input: RecordShotInput = {
        sessionId: testSession.id,
        timestamp: new Date(),
        impactPoint: null,
        targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
      };
      await expect(handler({ ...input, deviceScore: 110 })).rejects.toThrow(/Invalid score value/);
      await expect(handler(input)).rejects.toThrow(/Invalid target design/);
      expect(mockSessionRepository.saveShot).not.toHaveBeenCalled();
    });
  });

  describe('Success cases', () => {
    it('should retrieve the session and record an impact point', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const score = new Score(105);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(score);

      await handler({
        sessionId: testSession.id,
        impactPoint,
        timestamp: new Date(),
      });

      expect(mockSessionRepository.findById).toHaveBeenCalledWith(testSession.id);
      expect(mockScoreService.getTargetDesign).toHaveBeenCalledExactlyOnceWith(
        testSession.discipline,
        undefined,
        undefined,
      );
      expect(calculateScore).toHaveBeenCalledExactlyOnceWith(impactPoint);
      expect(vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![1]).toMatchObject({
        targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
        scoringGaugeProfileId: 'ISSF_AIR_4_50_2026',
      });
      expect(mockSessionRepository.saveShot).toHaveBeenCalledTimes(1);
    });

    it('should emit a ShotRecorded event', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const score = new Score(105);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(score);

      await handler({
        sessionId: testSession.id,
        impactPoint,
        timestamp: new Date(),
      });

      expect(mockEventBus.emit).toHaveBeenCalledTimes(1);
      expect(mockEventBus.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ShotRecorded',
          aggregateId: testSession.id,
        }),
      );
    });

    it('emits an isolated acquisition without storing it in the ordinary Session', async () => {
      const acquisitionContext = {
        shotDisposition: 'ISOLATED' as const,
        owner: 'qualification-recovery',
        referenceId: 'recovery-run-1',
      };
      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(new Score(105));

      await handler({
        sessionId: testSession.id,
        impactPoint: new ImpactPoint(5.2, -3.8),
        timestamp: new Date(),
        acquisitionContext,
      });

      expect(mockEventBus.emit).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ShotRecorded', acquisitionContext }),
      );
      expect(mockSessionRepository.saveShot).not.toHaveBeenCalled();
    });

    it('should record multiple impact points sequentially', async () => {
      const impactPoint1 = new ImpactPoint(5.2, -3.8);
      const impactPoint2 = new ImpactPoint(-2.1, 4.5);
      const score = new Score(105);

      calculateScore.mockReturnValue(score);

      let updatedSession = testSession;
      vi.mocked(mockSessionRepository.findById).mockResolvedValue(updatedSession);
      await handler({
        sessionId: testSession.id,
        impactPoint: impactPoint1,
        timestamp: new Date(),
      });

      const savedSession = vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![0];
      updatedSession = savedSession;
      vi.mocked(mockSessionRepository.findById).mockResolvedValue(updatedSession);
      await handler({
        sessionId: testSession.id,
        impactPoint: impactPoint2,
        timestamp: new Date(),
      });

      expect(mockSessionRepository.saveShot).toHaveBeenCalledTimes(2);
      expect(mockEventBus.emit).toHaveBeenCalledTimes(2);
    });

    it('should use the device score when provided', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const calculatedScore = new Score(105);
      const deviceScore = 103;

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(calculatedScore);

      await handler({
        sessionId: testSession.id,
        impactPoint,
        timestamp: new Date(),
        deviceScore,
      });

      expect(mockSessionRepository.saveShot).toHaveBeenCalledTimes(1);
      const saved = vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![0];
      const lastShot = saved.allShots.at(-1);
      assert.isDefined(lastShot);
      expect(lastShot.score.value).toBe(103);
      expect(lastShot.deviceScore?.value).toBe(103);
    });

    it('should use the calculated score when device score is not provided', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const calculatedScore = new Score(105);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(calculatedScore);

      await handler({
        sessionId: testSession.id,
        impactPoint,
        timestamp: new Date(),
      });

      expect(mockSessionRepository.saveShot).toHaveBeenCalledTimes(1);
      const saved = vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![0];
      const lastShot = saved.allShots.at(-1);
      assert.isDefined(lastShot);
      expect(lastShot.score.value).toBe(105);
      expect(lastShot.deviceScore).toBeUndefined();
    });

    it('should call calculateScore for beam rifle discipline as well', async () => {
      const beamSession = Session.create(Discipline.beamRifle10m());
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const score = new Score(105);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(beamSession);
      calculateScore.mockReturnValue(score);

      await handler({
        sessionId: beamSession.id,
        impactPoint,
        timestamp: new Date(),
      });

      expect(mockScoreService.getTargetDesign).toHaveBeenCalledExactlyOnceWith(
        beamSession.discipline,
        undefined,
        undefined,
      );
      expect(calculateScore).toHaveBeenCalledExactlyOnceWith(impactPoint);
      expect(vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![1]).toMatchObject({
        targetProfileId: 'JRSF_BEAM_RIFLE_10M',
        scoringGaugeProfileId: 'JRSF_BEAM_RIFLE_VIRTUAL_6_00',
      });
    });

    it('should call discrepancyDetector.detect when device score is provided', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const calculatedScore = new Score(105);
      const deviceScore = 98;

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(calculatedScore);

      await handler({
        sessionId: testSession.id,
        impactPoint,
        timestamp: new Date(),
        deviceScore,
      });

      expect(mockDiscrepancyDetector.detect).toHaveBeenCalledTimes(1);
      expect(mockDiscrepancyDetector.detect).toHaveBeenCalledWith(
        expect.objectContaining({
          deviceScore: 98,
          calculatedScore,
          impactPoint,
          sessionId: testSession.id,
          discipline: testSession.discipline.value,
          mode: testSession.mode.value,
        }),
      );
    });

    it('should not call discrepancyDetector.detect when device score is not provided', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const calculatedScore = new Score(105);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(calculatedScore);

      await handler({
        sessionId: testSession.id,
        impactPoint,
        timestamp: new Date(),
      });

      expect(mockDiscrepancyDetector.detect).not.toHaveBeenCalled();
    });
  });

  describe('RING/DECIMAL scoring mode', () => {
    it('should store decimal score as-is in DECIMAL mode (9.7 -> 97)', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const deviceScore = 97;

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(new Score(97));

      await handler({
        sessionId: testSession.id,
        impactPoint,
        timestamp: new Date(),
        deviceScore,
      });

      const saved = vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![0];
      const lastShot = saved.allShots.at(-1);
      assert.isDefined(lastShot);
      expect(lastShot.score.value).toBe(97);
    });

    it('should floor the device score in RING mode (97 -> 90)', async () => {
      const ringSession = Session.create(Discipline.beamRifle10m(), 'RING');
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const deviceScore = 97;

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(ringSession);
      calculateScore.mockReturnValue(new Score(97));

      await handler({
        sessionId: ringSession.id,
        impactPoint,
        timestamp: new Date(),
        deviceScore,
      });

      const saved = vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![0];
      const lastShot = saved.allShots.at(-1);
      assert.isDefined(lastShot);
      expect(lastShot.score.value).toBe(90);
    });

    it('should floor the calculated score in RING mode (89 -> 80)', async () => {
      const ringSession = Session.create(Discipline.beamRifle10m(), 'RING');
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const calculatedScore = new Score(89);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(ringSession);
      calculateScore.mockReturnValue(calculatedScore);

      await handler({
        sessionId: ringSession.id,
        impactPoint,
        timestamp: new Date(),
      });

      const saved = vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![0];
      const lastShot = saved.allShots.at(-1);
      assert.isDefined(lastShot);
      expect(lastShot.score.value).toBe(80);
    });

    it('should keep integer score (100) as 100 in RING mode', async () => {
      const ringSession = Session.create(Discipline.beamRifle10m(), 'RING');
      const impactPoint = new ImpactPoint(0, 0);
      const deviceScore = 100;

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(ringSession);
      calculateScore.mockReturnValue(new Score(100));

      await handler({
        sessionId: ringSession.id,
        impactPoint,
        timestamp: new Date(),
        deviceScore,
      });

      const saved = vi.mocked(mockSessionRepository.saveShot).mock.calls[0]![0];
      const lastShot = saved.allShots.at(-1);
      assert.isDefined(lastShot);
      expect(lastShot.score.value).toBe(100);
    });
  });

  describe('Error cases', () => {
    it('awaits progress before emitting a successful shot and exposes a saved-shot progress failure', async () => {
      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(new Score(100));
      let finishProgress!: () => void;
      const progress = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishProgress = resolve;
          }),
      );
      const record = createRecordShotHandler(
        mockSessionRepository,
        mockScoreService,
        mockEventBus,
        mockDiscrepancyDetector,
        progress,
      );
      const pending = record({ sessionId: testSession.id, impactPoint: null, timestamp: new Date() });
      await vi.waitFor(() => expect(progress).toHaveBeenCalledOnce());
      expect(mockSessionRepository.saveShot).toHaveBeenCalledOnce();
      expect(mockEventBus.emit).not.toHaveBeenCalled();
      finishProgress();
      await pending;
      expect(mockEventBus.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'ShotRecorded' }));
      vi.mocked(mockEventBus.emit).mockClear();
      progress.mockRejectedValueOnce(new Error('Competition save failed'));
      await expect(record({ sessionId: testSession.id, impactPoint: null, timestamp: new Date() })).rejects.toThrow(
        'The shot was saved, but competition progress failed',
      );
      expect(mockEventBus.emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: 'ShotRecordingFailed',
          aggregateId: testSession.id,
          message: expect.stringContaining('Contact a Range Officer'),
        }),
      );
    });

    it('should throw an error when session is not found', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      vi.mocked(mockSessionRepository.findById).mockResolvedValue(null);

      await expect(
        handler({
          sessionId: 'non-existent-id',
          impactPoint,
          timestamp: new Date(),
        }),
      ).rejects.toThrow('Session not found');
    });

    it('should throw an error when repository save fails', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const score = new Score(105);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(score);
      vi.mocked(mockSessionRepository.saveShot).mockRejectedValue(new Error('Repository save failed'));

      await expect(
        handler({
          sessionId: testSession.id,
          impactPoint,
          timestamp: new Date(),
        }),
      ).rejects.toThrow('Repository save failed');
    });

    it('should throw an error when event bus emit fails', async () => {
      const impactPoint = new ImpactPoint(5.2, -3.8);
      const score = new Score(105);

      vi.mocked(mockSessionRepository.findById).mockResolvedValue(testSession);
      calculateScore.mockReturnValue(score);
      vi.mocked(mockEventBus.emit).mockImplementation(() => {
        throw new Error('EventBus emit failed');
      });

      await expect(
        handler({
          sessionId: testSession.id,
          impactPoint,
          timestamp: new Date(),
        }),
      ).rejects.toThrow('EventBus emit failed');
    });
  });
});
