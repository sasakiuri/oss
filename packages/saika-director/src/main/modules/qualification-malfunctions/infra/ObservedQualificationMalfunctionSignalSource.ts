import { ObservedLaneSignalInbox } from '@/main/shared-infra/events/ObservedLaneSignalInbox';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import type {
  IQualificationMalfunctionSignalSource,
  QualificationMalfunctionSignalSnapshot,
} from '../domain/IQualificationMalfunctionSignalSource';

/** In-process inbox populated through the MQTT control-state event boundary. */
export class ObservedQualificationMalfunctionSignalSource implements IQualificationMalfunctionSignalSource {
  private readonly inbox = new ObservedLaneSignalInbox<QualificationMalfunctionSignalSnapshot>({
    read: (lane) => {
      const signal = lane.qualificationMalfunctionSignal;
      if (!signal?.signalId || !signal.context || !signal.signalledAt) return null;
      return {
        signalId: signal.signalId,
        laneId: signal.laneId,
        status: signal.status,
        competitionId: signal.context.competitionId,
        sessionId: signal.context.sessionId,
        participantId: signal.context.participantId,
        participantName: signal.context.participantName,
        startNumber: signal.context.startNumber,
        phase: signal.context.phase,
        stageIndex: signal.context.stageIndex,
        seriesIndex: signal.context.seriesIndex,
        seriesShotLimit: signal.context.seriesShotLimit,
        recordedShots: signal.context.recordedShots,
        timedTargetProgramId: signal.context.timedTargetProgramId,
        exposureIndex: signal.context.exposureIndex,
        message: signal.message,
        signalledAt: new Date(signal.signalledAt),
      };
    },
    fingerprint: immutableFingerprint,
    freeze: freezeSnapshot,
    changed: (signalId) => `Lane declaration ${signalId} changed its immutable context`,
  });

  observe(snapshot: MqttControlSnapshotDto): void {
    this.inbox.observe(snapshot);
  }

  findById(signalId: string): QualificationMalfunctionSignalSnapshot | null {
    return this.inbox.find(signalId);
  }
}

function immutableFingerprint(value: QualificationMalfunctionSignalSnapshot): string {
  return JSON.stringify({
    signalId: value.signalId,
    laneId: value.laneId,
    competitionId: value.competitionId,
    sessionId: value.sessionId,
    participantId: value.participantId,
    participantName: value.participantName,
    startNumber: value.startNumber,
    phase: value.phase,
    stageIndex: value.stageIndex,
    seriesIndex: value.seriesIndex,
    seriesShotLimit: value.seriesShotLimit,
    recordedShots: value.recordedShots,
    timedTargetProgramId: value.timedTargetProgramId,
    exposureIndex: value.exposureIndex,
    message: value.message,
    signalledAt: value.signalledAt.toISOString(),
  });
}

function freezeSnapshot(value: QualificationMalfunctionSignalSnapshot): QualificationMalfunctionSignalSnapshot {
  return Object.freeze({ ...value, signalledAt: new Date(value.signalledAt.getTime()) });
}
