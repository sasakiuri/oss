import { describe, it, expect } from 'vitest';
import { Result as ResultEntity } from '@/main/modules/results';
import { ResultId } from '@/main/modules/results';
import { EventId, ParticipantId } from '@/main/modules/championship';

describe('Result Entity', () => {
  const createResultId = () => ResultId.create(crypto.randomUUID());
  const createEventId = () => EventId.create(crypto.randomUUID());
  const createParticipantId = () => ParticipantId.create(crypto.randomUUID());

  describe('create', () => {
    it('should create result with shots', () => {
      const shots = [10.5, 10.2, 9.8];
      const result = ResultEntity.create({
        id: createResultId(),
        eventId: createEventId(),
        participantId: createParticipantId(),
        playerName: 'Test Player',
        affiliation: 'Test Team',
        totalScore: 30.5,
        seriesScores: [10.5, 10.0, 10.0],
        shots,
        relayNumber: 1,
      });

      expect(result.playerName).toBe('Test Player');
      expect(result.shots.length).toBe(60); // Padded to 60
      expect(result.shots[0]).toBe(10.5);
      expect(result.shots[1]).toBe(10.2);
      expect(result.shots[2]).toBe(9.8);
      expect(result).toMatchObject({ status: 'published', familyName: 'Test Player', sourceCompetitionId: null });
    });
  });

  describe('reconstruct', () => {
    it('keeps the stored shots and series as stored', () => {
      const result = ResultEntity.reconstruct({
        id: createResultId(),
        eventId: createEventId(),
        participantId: createParticipantId(),
        playerName: 'Test Player',
        affiliation: 'Test Team',
        totalScore: 30.5,
        seriesScores: [10.5, 10.0, 10.0],
        shots: [10.5, 10.2, 9.8],
        relayNumber: 1,
        confirmedAt: new Date('2026-09-01T00:00:00.000Z'),
        status: 'confirmed',
        familyName: '',
      });

      expect(result.shots).toEqual([10.5, 10.2, 9.8]);
      expect(result.seriesScores).toEqual([10.5, 10.0, 10.0]);
      expect(result).toMatchObject({ familyName: 'Test Player', sourceLaneId: null, rankingShots: [] });
      expect(Object.isFrozen(result) && Object.isFrozen(result.shots)).toBe(true);
    });
  });
});
