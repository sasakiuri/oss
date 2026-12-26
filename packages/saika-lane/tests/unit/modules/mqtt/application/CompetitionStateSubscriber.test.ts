// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { CompetitionStateSubscriber } from '@/main/modules/mqtt/application/CompetitionStateSubscriber';

import {
  createMockMqttClient,
  createMockCompetitionRepository,
  createMockCommandBus,
} from '../../../../helpers/mockDependencies';

const COMPETITION_ID = 'b2222222-2222-4222-a222-222222222222';
const LANE_ID = 'a1111111-1111-4111-a111-111111111111';

function validState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    competitionId: COMPETITION_ID,
    competitionTypeId: 'BR60S',
    competitionTypeName: '10m Beam Rifle 60 shots standing',
    discipline: 'BEAM_RIFLE_10M',
    roundName: 'Qualification',
    acc: 'DECIMAL',
    phase: 'NOT_STARTED',
    shotsPerSeries: 10,
    totalSeries: 6,
    totalShots: 60,
    laneIds: [LANE_ID],
    startedAt: null,
    finishedAt: null,
    publishedAt: new Date().toISOString(),
    ...overrides,
  };
}

function matchingCompetition(rulePackIdentity?: CompetitionState['config']['rulePackIdentity']): CompetitionState {
  return {
    id: COMPETITION_ID,
    phase: 'IDLE',
    config: {
      rulePackIdentity,
      name: 'Qualification',
      acc: 'DECIMAL',
      shotsPerSeries: 10,
      stages: [
        { scored: false, series: [{ maxShots: 0 }] },
        {
          scored: true,
          series: Array.from({ length: 6 }, () => ({ maxShots: 10 })),
        },
      ],
    },
  } as unknown as CompetitionState;
}

describe('CompetitionStateSubscriber', () => {
  let mqttClient: ReturnType<typeof createMockMqttClient>;
  let commandBus: ReturnType<typeof createMockCommandBus>;
  let competitionRepository: ICompetitionRepository;
  let subscriber: CompetitionStateSubscriber;
  let retainedPayload: string | null;

  beforeEach(() => {
    retainedPayload = JSON.stringify(validState());
    mqttClient = createMockMqttClient();
    mqttClient.subscribe.mockImplementation(async (topic) => {
      if (retainedPayload) mqttClient.emitMessage(topic, Buffer.from(retainedPayload));
    });

    commandBus = createMockCommandBus();
    vi.mocked(commandBus.execute).mockResolvedValue({
      competitionId: COMPETITION_ID,
      sessionId: 'd4444444-4444-4444-a444-444444444444',
    });
    competitionRepository = createMockCompetitionRepository();
    subscriber = new CompetitionStateSubscriber(mqttClient, commandBus, competitionRepository, 10);
  });

  it('registers the state listener before it subscribes', async () => {
    await subscriber.subscribe(COMPETITION_ID);
    const [subscribedAt] = vi.mocked(mqttClient.subscribe).mock.invocationCallOrder;
    const [listenedAt] = vi.mocked(mqttClient.onMessage).mock.invocationCallOrder;
    expect(listenedAt).toBeLessThan(subscribedAt!);
  });

  it('subscribes before bootstrapping a matching local competition ID', async () => {
    await subscriber.subscribe(COMPETITION_ID);

    expect(mqttClient.subscribe).toHaveBeenCalledWith(`saika/competition/${COMPETITION_ID}/state`, 1);
    expect(commandBus.execute).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ competitionId: COMPETITION_ID, competitionTypeId: 'BR60S' }),
    );
  });

  it('reuses an existing compatible competition', async () => {
    vi.mocked(competitionRepository.findById).mockResolvedValue(matchingCompetition());
    vi.mocked(competitionRepository.findActive).mockResolvedValue(matchingCompetition());

    await subscriber.subscribe(COMPETITION_ID);

    expect(commandBus.execute).not.toHaveBeenCalled();
  });

  it('does not create a replacement run when restoring a membership with no saved competition', async () => {
    vi.mocked(competitionRepository.findActive).mockResolvedValue({
      ...matchingCompetition(),
      id: 'another-competition',
    } as CompetitionState);
    await expect(subscriber.subscribe(COMPETITION_ID, 'restore')).rejects.toMatchObject({
      code: 'MQTT_COMPETITION_STATE_MISMATCH',
    });
    expect(commandBus.execute).not.toHaveBeenCalled();
    expect(mqttClient.unsubscribe).toHaveBeenCalledWith(`saika/competition/${COMPETITION_ID}/state`);
  });

  it('rejects a saved membership for another run even when Director has not started it', async () => {
    vi.mocked(competitionRepository.findById).mockResolvedValue(matchingCompetition());
    vi.mocked(competitionRepository.findActive).mockResolvedValue({
      ...matchingCompetition(),
      id: 'another-competition',
    } as CompetitionState);
    await expect(subscriber.subscribe(COMPETITION_ID, 'restore')).rejects.toMatchObject({
      code: 'MQTT_COMPETITION_STATE_MISMATCH',
    });
    expect(commandBus.execute).not.toHaveBeenCalled();
  });

  it('restores subscriptions when the Lane finished before Director retained completion', async () => {
    vi.mocked(competitionRepository.findById).mockResolvedValue({
      ...matchingCompetition(),
      phase: 'FINISHED',
    } as CompetitionState);
    retainedPayload = JSON.stringify(
      validState({
        phase: 'MATCH',
        startedAt: new Date().toISOString(),
      }),
    );

    await subscriber.subscribe(COMPETITION_ID, 'restore');

    expect(commandBus.execute).not.toHaveBeenCalled();
  });

  it('rejects reattachment of finished A while a different B is active', async () => {
    vi.mocked(competitionRepository.findById).mockResolvedValue({
      ...matchingCompetition(),
      phase: 'FINISHED',
    } as CompetitionState);
    vi.mocked(competitionRepository.findActive).mockResolvedValue({
      ...matchingCompetition(),
      id: 'different-run',
    } as CompetitionState);
    retainedPayload = JSON.stringify(validState({ phase: 'MATCH', startedAt: new Date().toISOString() }));
    await expect(subscriber.subscribe(COMPETITION_ID)).rejects.toThrow();
    expect(commandBus.execute).not.toHaveBeenCalled();
  });

  it('accepts retained active timer metadata from the Director', async () => {
    vi.mocked(competitionRepository.findActive).mockResolvedValue(matchingCompetition());
    vi.mocked(competitionRepository.findById).mockResolvedValue(matchingCompetition());
    const timerStartAt = new Date().toISOString();
    retainedPayload = JSON.stringify(
      validState({
        phase: 'MATCH',
        startedAt: timerStartAt,
        activeTimer: {
          timerScope: 'STAGE',
          timerStartAt,
          timerDurationSeconds: 2_700,
          stageIndex: 1,
          seriesIndex: null,
        },
      }),
    );

    await expect(subscriber.subscribe(COMPETITION_ID)).resolves.toMatchObject({
      activeTimer: {
        timerScope: 'STAGE',
        timerStartAt,
        timerDurationSeconds: 2_700,
        stageIndex: 1,
        seriesIndex: null,
      },
    });
  });

  it('rejects an incompatible existing competition', async () => {
    vi.mocked(competitionRepository.findById).mockResolvedValue(matchingCompetition());
    vi.mocked(competitionRepository.findActive).mockResolvedValue(matchingCompetition());
    retainedPayload = JSON.stringify(validState({ totalShots: 40 }));

    await expect(subscriber.subscribe(COMPETITION_ID)).rejects.toMatchObject({
      code: 'MQTT_COMPETITION_STATE_MISMATCH',
    });
  });

  it.each([
    ['REQUIRED', 'different', false],
    ['REQUIRED', 'missing', false],
    ['REQUIRED', 'current', true],
    ['ADVISORY', 'different', true],
    ['DISABLED', 'missing', true],
  ] as const)(
    'checks the saved competition in %s mode with a %s fingerprint',
    async (compatibilityMode, saved, allowed) => {
      const identity = {
        id: 'ISSF:2026:AR60:QUALIFICATION',
        schemaVersion: 1 as const,
        fingerprint: { algorithm: 'SHA-256' as const, value: 'a'.repeat(64) },
      };
      retainedPayload = JSON.stringify(
        validState({
          competitionTypeId: 'AR60',
          definitionBinding: { protocolVersion: 1, compatibilityMode, rulePack: identity },
        }),
      );
      subscriber = new CompetitionStateSubscriber(mqttClient, commandBus, competitionRepository, 10, () => ({
        id: 'AR60',
        rulePackIdentity: identity,
      }));
      const previous = { ...identity, fingerprint: { ...identity.fingerprint, value: 'b'.repeat(64) } };
      const competition = matchingCompetition(
        saved === 'missing' ? undefined : saved === 'different' ? previous : identity,
      );
      vi.mocked(competitionRepository.findById).mockResolvedValue(competition);
      vi.mocked(competitionRepository.findActive).mockResolvedValue(competition);
      const rejoin = subscriber.subscribe(COMPETITION_ID);
      expect(await Promise.allSettled([rejoin])).toMatchObject([
        allowed
          ? { status: 'fulfilled', value: { competitionId: COMPETITION_ID } }
          : { status: 'rejected', reason: { code: 'MQTT_COMPETITION_STATE_MISMATCH' } },
      ]);
      expect(commandBus.execute).not.toHaveBeenCalled();
    },
  );

  it('rejects a required Rule Pack fingerprint mismatch before bootstrapping', async () => {
    const requiredIdentity = {
      id: 'ISSF:2026:AR60:QUALIFICATION',
      schemaVersion: 1 as const,
      fingerprint: { algorithm: 'SHA-256' as const, value: 'a'.repeat(64) },
    };
    retainedPayload = JSON.stringify(
      validState({
        competitionTypeId: 'AR60',
        definitionBinding: {
          protocolVersion: 1,
          compatibilityMode: 'REQUIRED',
          rulePack: requiredIdentity,
        },
      }),
    );
    subscriber = new CompetitionStateSubscriber(mqttClient, commandBus, competitionRepository, 10, () => ({
      id: 'AR60',
      rulePackIdentity: {
        ...requiredIdentity,
        fingerprint: { ...requiredIdentity.fingerprint, value: 'b'.repeat(64) },
      },
    }));

    await expect(subscriber.subscribe(COMPETITION_ID)).rejects.toMatchObject({
      code: 'MQTT_COMPETITION_STATE_MISMATCH',
    });
    expect(commandBus.execute).not.toHaveBeenCalled();
  });

  it('times out when no valid retained state is available', async () => {
    retainedPayload = JSON.stringify({ competitionId: COMPETITION_ID });

    await expect(subscriber.subscribe(COMPETITION_ID)).rejects.toMatchObject({
      code: 'MQTT_COMPETITION_STATE_TIMEOUT',
    });
  });

  it('does not bootstrap a new lane into an already running competition', async () => {
    retainedPayload = JSON.stringify(
      validState({
        phase: 'MATCH',
        startedAt: new Date().toISOString(),
      }),
    );

    await expect(subscriber.subscribe(COMPETITION_ID)).rejects.toMatchObject({
      code: 'MQTT_COMPETITION_STATE_MISMATCH',
    });
  });

  it('unsubscribes from the exact state topic', async () => {
    await subscriber.subscribe(COMPETITION_ID);
    await subscriber.unsubscribe();

    expect(mqttClient.unsubscribe).toHaveBeenCalledWith(`saika/competition/${COMPETITION_ID}/state`);
  });
  it('propagates connected unsubscribe failures and permits a retry', async () => {
    await subscriber.subscribe(COMPETITION_ID);
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('unsubscribe failed'));
    await expect(subscriber.unsubscribe()).rejects.toThrow('unsubscribe failed');
    await expect(subscriber.unsubscribe()).resolves.toBeUndefined();
    expect(mqttClient.unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('tolerates unsubscribe failures after transport disconnection', async () => {
    await subscriber.subscribe(COMPETITION_ID);
    vi.mocked(mqttClient.isConnected).mockReturnValue(false);
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('disconnected'));
    await expect(subscriber.unsubscribe()).resolves.toBeUndefined();
  });
  it.each([
    { failure: 'mismatch', code: 'MQTT_COMPETITION_STATE_MISMATCH' },
    { failure: 'timeout', code: 'MQTT_COMPETITION_STATE_TIMEOUT' },
  ])('preserves the original $failure error and logs cleanup failures', async ({ failure, code }) => {
    if (failure === 'mismatch') {
      vi.mocked(competitionRepository.findById).mockResolvedValue(matchingCompetition());
      vi.mocked(competitionRepository.findActive).mockResolvedValue(matchingCompetition());
      retainedPayload = JSON.stringify(validState({ totalShots: 40 }));
    } else retainedPayload = null;
    vi.mocked(mqttClient.unsubscribe).mockRejectedValueOnce(new Error('cleanup failed'));
    await expect(subscriber.subscribe(COMPETITION_ID)).rejects.toMatchObject({ code });
    expect(warn).toHaveBeenCalledWith(
      '[CompetitionStateSubscriber] Failed to clean up competition subscription',
      'mqtt',
      { competitionId: COMPETITION_ID, error: 'cleanup failed' },
    );
    await expect(subscriber.unsubscribe()).resolves.toBeUndefined();
    expect(mqttClient.unsubscribe).toHaveBeenCalledTimes(2);
  });
});
