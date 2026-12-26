// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  MqttObservationRecorder,
  type MqttObservationRecorderDependencies as Dependencies,
} from '@/main/modules/mqtt/application/MqttObservationRecorder';
import {
  EMPTY_COMPETITION_LANE_DATA,
  type DirectorLaneSnapshot,
  type MqttControlSnapshot,
} from '@/main/modules/mqtt/application/DirectorMqttTypes';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import {
  LANE_ID,
  COMPETITION_ID,
  hardwareState,
  qualificationRecoveryState,
  qualificationRecoveryShot,
} from '../../../../../helpers/mqtt/directorMqttFixtures';
import { observationEvidence as evidence } from '../../../../../helpers/mqtt/observationEvidence';

function recorder() {
  const emitEvent = vi.fn<Dependencies['eventBus']['emit']>();
  const appendObservationEvidence = vi.fn<Dependencies['shotObservationEvidenceJournal']['append']>();
  const preservePending = vi.fn<Dependencies['shotObservationEvidenceJournal']['preservePending']>();
  const observeShootOffShot = vi.fn<Dependencies['finalOperationService']['observeShootOffShot']>();
  const { callbacks } = new MqttObservationRecorder({
    eventBus: { emit: emitEvent },
    competitionTypeRegistry: { get: () => BR60S },
    competitionShotJournal: { append: vi.fn(), findByCompetition: () => [] },
    firingWindowJournal: {
      appendBoundary: () => true,
      appendViolation: () => true,
      findBoundariesByCompetition: () => [],
      findViolationsByCompetition: () => [],
    },
    shotObservationEvidenceJournal: { append: appendObservationEvidence, preservePending },
    finalOperationService: { observeShootOffShot },
  });
  const emitted = (type: string) => emitEvent.mock.calls.map(([event]) => event).filter((event) => event.type === type);
  return { callbacks, emitEvent, emitted, appendObservationEvidence, preservePending, observeShootOffShot };
}
function lane(laneId: string, laneAlias: string, status: 'offline' | 'connected'): DirectorLaneSnapshot {
  const hardware = hardwareState();
  return {
    ...EMPTY_COMPETITION_LANE_DATA,
    laneId,
    laneAlias,
    hardware: { ...hardware, laneId, laneAlias, connection: { ...hardware.connection, status } },
    safetyState: null,
    rangeOfficerRequest: null,
    qualificationMalfunctionSignal: null,
    estComplaintSignal: null,
    lastRawShot: null,
    lastSeenAt: hardware.publishedAt,
  };
}
function connectedSnapshot(): MqttControlSnapshot {
  return {
    connected: true,
    brokerUrl: 'mqtt://localhost:1883',
    activeCompetitionId: null,
    competitions: [],
    lastCommand: null,
    lanes: [lane(LANE_ID, 'Lane 3', 'connected')],
  };
}
describe('MqttObservationRecorder', () => {
  it('reports a pending observation only when its original bytes could not be saved', () => {
    const { callbacks, emitted, preservePending } = recorder();
    const input = {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      sessionId: null,
      reason: 'UNREADABLE_RECORD' as const,
      bytes: Buffer.from([1, 2, 3]),
    };
    callbacks.onPendingObservation(input);
    expect(preservePending).toHaveBeenCalledWith(input);
    expect(emitted('MqttConnectionError')).toHaveLength(0);
    preservePending.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(() => callbacks.onPendingObservation(input)).not.toThrow();
    expect(emitted('MqttConnectionError')).toEqual([
      {
        type: 'MqttConnectionError',
        timestamp: expect.any(Number),
        message: 'Unreadable observation document could not be saved',
      },
    ]);
  });
  it('announces each connected Lane channel once and again after a session reset', () => {
    const { callbacks, emitted } = recorder();

    callbacks.onStateChanged(connectedSnapshot());
    callbacks.onStateChanged(connectedSnapshot());
    expect(emitted('LaneConnected')).toEqual([
      { type: 'LaneConnected', timestamp: expect.any(Number), laneId: LANE_ID, channel: 3 },
    ]);
    expect(emitted('MqttControlStateChanged')).toHaveLength(2);

    callbacks.onSessionReset();
    callbacks.onStateChanged(connectedSnapshot());
    expect(emitted('LaneConnected')).toHaveLength(2);
  });

  it('reports connection errors', () => {
    const { callbacks, emitted } = recorder();

    callbacks.onError('broker refused');

    expect(emitted('MqttConnectionError')).toEqual([
      { type: 'MqttConnectionError', timestamp: expect.any(Number), message: 'broker refused' },
    ]);
  });

  it('journals shot observation evidence and keeps receiving when the journal fails', () => {
    const { callbacks, emitted, appendObservationEvidence } = recorder();

    callbacks.onShotObservationEvidenceObserved(evidence, '{"evidence":1}');
    appendObservationEvidence.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(() => callbacks.onShotObservationEvidenceObserved(evidence, '{}')).not.toThrow();

    expect(emitted('MqttConnectionError')).toHaveLength(0);
    expect(appendObservationEvidence).toHaveBeenNthCalledWith(1, {
      evidence,
      payloadJson: '{"evidence":1}',
      observedAt: expect.any(Date),
    });
    expect(emitted('ShotObservationEvidenceObserved')).toEqual([
      {
        type: 'ShotObservationEvidenceObserved',
        timestamp: appendObservationEvidence.mock.calls[0]![0].observedAt.getTime(),
        evidence,
        observedAt: appendObservationEvidence.mock.calls[0]![0].observedAt,
      },
    ]);
  });

  it('passes Final shoot-off shots to the Final operation service and keeps receiving on failure', () => {
    const { callbacks, observeShootOffShot } = recorder();
    const runId = crypto.randomUUID(),
      shotId = crypto.randomUUID();
    const shot = {
      runId,
      competitionId: COMPETITION_ID,
      iteration: 2,
      laneId: LANE_ID,
      shotId,
      effectiveScoreX10: 103,
      schemaVersion: 1 as const,
      deviceScoreX10: 99,
      calculatedScoreX10: 103,
      innerTen: false,
      receivedAt: '2026-08-30T00:00:05.010Z',
      publishedAt: '2026-08-30T00:00:05.020Z',
      x: 1.5,
      y: -2,
      firedAt: '2026-08-30T00:00:05.000Z',
    };

    callbacks.onCompetitionShootOffShotObserved(shot, JSON.stringify(shot));
    observeShootOffShot.mockImplementationOnce(() => {
      throw new Error('closed run');
    });
    expect(() => callbacks.onCompetitionShootOffShotObserved(shot, JSON.stringify(shot))).not.toThrow();

    expect(observeShootOffShot).toHaveBeenNthCalledWith(1, {
      runId,
      competitionId: COMPETITION_ID,
      iteration: 2,
      laneId: LANE_ID,
      shotId,
      scoreX10: 103,
      x: 1.5,
      y: -2,
      firedAt: '2026-08-30T00:00:05.000Z',
    });
  });

  it('emits Qualification recovery state and shot observations for the independent audit workflow', () => {
    const { callbacks, emitEvent } = recorder();
    const state = qualificationRecoveryState();
    const shot = qualificationRecoveryShot();
    callbacks.onQualificationRecoveryStateObserved(state, JSON.stringify(state));
    callbacks.onQualificationRecoveryShotObserved(shot, JSON.stringify(shot));

    expect(emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'QualificationRecoveryStateObserved', state }),
    );
    expect(emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'QualificationRecoveryShotObserved', shot }),
    );
  });

  it('lets a connected replacement use the alias number of an offline Lane', () => {
    const offlineLaneId = '44444444-4444-4444-8444-444444444444';
    const replacementLaneId = '55555555-5555-4555-8555-555555555555';
    const { callbacks, emitEvent } = recorder();
    callbacks.onStateChanged({
      ...connectedSnapshot(),
      lanes: [lane(offlineLaneId, 'Lane 1', 'offline'), lane(replacementLaneId, 'Lane 1', 'connected')],
    });

    expect(emitEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'MqttControlStateChanged',
        snapshot: expect.objectContaining({
          lanes: [
            expect.objectContaining({ laneId: offlineLaneId, firingPointNumber: null }),
            expect.objectContaining({ laneId: replacementLaneId, firingPointNumber: 1 }),
          ],
        }),
      }),
    );
  });
});
