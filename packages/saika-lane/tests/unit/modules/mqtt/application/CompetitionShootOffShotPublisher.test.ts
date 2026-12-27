// SPDX-License-Identifier: Apache-2.0
import type { CompetitionShootOffShotPayload } from '@sasakiuri/saika-protocol/CompetitionShootOffShot';
import { describe, expect, it, vi } from 'vitest';

import type {
  CompetitionShootOffWindow,
  ICompetitionShootOffControl,
  ICompetitionShootOffShotOutbox,
} from '@/main/modules/competition-shoot-off';
import { CompetitionShootOffShotPublisher } from '@/main/modules/mqtt/application/CompetitionShootOffShotPublisher';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { createMockEventBus, createMockMqttClient } from '../../../../helpers/mockDependencies';

const competitionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const runId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const laneId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const shotId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const openState: CompetitionShootOffWindow = {
  competitionId,
  runId,
  iteration: 1,
  timerStartAt: '2026-09-02T03:00:00.000Z',
  timerDurationSeconds: 50,
  shotsPerLane: 1,
  status: 'OPEN',
  recordedShotIds: [],
};

describe('CompetitionShootOffShotPublisher', () => {
  it('claims only the independent shot of the open competition, even when firing times overlap', () => {
    const eventBus = createMockEventBus();
    const control: ICompetitionShootOffControl = {
      getState: () => openState,
      canAcceptShot: () => true,
      open: vi.fn(),
      close: vi.fn(),
      recordShot: vi.fn(),
    };
    const outbox: ICompetitionShootOffShotOutbox = {
      findByRound: () => [],
      enqueue: vi.fn(),
      findPending: () => [],
      hasShot: () => false,
      iterationsByShot: () => new Map(),
      markPublished: vi.fn(),
    };
    new CompetitionShootOffShotPublisher(createMockMqttClient(), eventBus, { laneId: () => laneId }, control, outbox);
    const emit = (
      id: string | null,
      mode: Mode,
      isolated = false,
      shootOff: { runId: string; iteration: number } | null = { runId, iteration: 1 },
    ) => {
      const shot = Shot.create({
        impactPoint: new ImpactPoint(0, 0),
        score: new Score(109),
        innerTen: true,
        mode,
        timestamp: new Date('2026-09-02T03:00:25.000Z'),
        shotNumber: 1,
        seriesNumber: 1,
        ...(id
          ? {
              competitionContext: {
                competitionId: id,
                stageIndex: 1,
                seriesIndex: 0,
                ...(shootOff ? { shootOff } : {}),
              },
            }
          : {}),
      });
      eventBus.emit({
        type: 'ShotRecorded',
        aggregateId: 'session',
        timestamp: Date.now(),
        shot,
        scoringMode: 'DECIMAL',
        ...(isolated
          ? { acquisitionContext: { shotDisposition: 'ISOLATED' as const, owner: 'recovery', referenceId: 'other' } }
          : {}),
      });
      return shot;
    };
    emit(null, Mode.sighting());
    emit('other-competition', Mode.sighting());
    emit(competitionId, Mode.match());
    emit(competitionId, Mode.sighting(), true);
    emit(competitionId, Mode.sighting(), false, null);
    emit(competitionId, Mode.sighting(), false, { runId: laneId, iteration: 1 });
    emit(competitionId, Mode.sighting(), false, { runId, iteration: 2 });
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(control.recordShot).not.toHaveBeenCalled();

    const accepted = emit(competitionId, Mode.sighting());
    expect(outbox.enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ competitionId, runId, iteration: 1, laneId, shotId: accepted.id }),
    );
    expect(control.recordShot).toHaveBeenCalledExactlyOnceWith(competitionId, accepted.id, accepted.timestamp);
  });

  it('restores the one-shot guard from the durable outbox after a process interruption', () => {
    const recordShot = vi.fn(() => ({ ...openState, status: 'COMPLETE' as const, recordedShotIds: [shotId] }));
    const control = {
      getState: vi.fn(() => openState),
      recordShot,
    } as unknown as ICompetitionShootOffControl;
    const persisted: CompetitionShootOffShotPayload = {
      schemaVersion: 1,
      competitionId,
      runId,
      iteration: 1,
      laneId,
      shotId,
      x: null,
      y: null,
      effectiveScoreX10: 101,
      deviceScoreX10: 101,
      calculatedScoreX10: 101,
      innerTen: false,
      firedAt: '2026-09-02T03:00:25.000Z',
      receivedAt: '2026-09-02T03:00:25.100Z',
      publishedAt: '2026-09-02T03:00:25.200Z',
    };
    const outbox = {
      findByRound: vi.fn(() => [{ ...persisted, shotId: 'other-shot', competitionId: 'other-competition' }, persisted]),
    } as unknown as ICompetitionShootOffShotOutbox;
    const laneIdentity = { laneId: () => laneId };
    const eventBus = { on: vi.fn(() => () => undefined) } as unknown as IEventBus;

    new CompetitionShootOffShotPublisher({} as IMqttClientService, eventBus, laneIdentity, control, outbox);

    expect(outbox.findByRound).toHaveBeenCalledWith(runId, 1, laneId);
    expect(recordShot).toHaveBeenCalledExactlyOnceWith(competitionId, shotId, new Date('2026-09-02T03:00:25.000Z'));
  });
});
