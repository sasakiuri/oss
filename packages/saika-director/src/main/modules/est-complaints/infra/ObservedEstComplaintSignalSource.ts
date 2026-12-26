// SPDX-License-Identifier: Apache-2.0
import { ObservedLaneSignalInbox } from '@/main/shared-infra/events/ObservedLaneSignalInbox';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import type { EstComplaintSignalSnapshot, IEstComplaintSignalSource } from '../domain/IEstComplaintSignalSource';

/** In-process inbox populated through the MQTT control-state event boundary. */
export class ObservedEstComplaintSignalSource implements IEstComplaintSignalSource {
  private readonly inbox = new ObservedLaneSignalInbox<EstComplaintSignalSnapshot>({
    read: (lane) => {
      const signal = lane.estComplaintSignal;
      if (!signal?.signalId || !signal.issue || !signal.context || !signal.signalledAt) return null;
      return {
        signalId: signal.signalId,
        laneId: signal.laneId,
        firingPointNumber: lane.firingPointNumber,
        status: signal.status,
        issue: signal.issue,
        context: structuredClone(signal.context),
        message: signal.message,
        signalledAt: new Date(signal.signalledAt),
      };
    },
    fingerprint: immutableFingerprint,
    freeze: freezeSnapshot,
    changed: (signalId) => `Lane EST complaint ${signalId} changed its immutable context`,
  });

  observe(snapshot: MqttControlSnapshotDto): void {
    this.inbox.observe(snapshot);
  }

  findById(signalId: string): EstComplaintSignalSnapshot | null {
    return this.inbox.find(signalId);
  }

  listByCompetition(competitionId: string): EstComplaintSignalSnapshot[] {
    return this.inbox.values().filter((snapshot) => snapshot.context.competitionId === competitionId);
  }
}

function immutableFingerprint(value: EstComplaintSignalSnapshot): string {
  return JSON.stringify({
    signalId: value.signalId,
    laneId: value.laneId,
    firingPointNumber: value.firingPointNumber,
    issue: value.issue,
    context: value.context,
    message: value.message,
    signalledAt: value.signalledAt.toISOString(),
  });
}

function freezeSnapshot(value: EstComplaintSignalSnapshot): EstComplaintSignalSnapshot {
  const context = structuredClone(value.context);
  if (context.lastShot) Object.freeze(context.lastShot);
  Object.freeze(context);
  return Object.freeze({ ...value, context, signalledAt: new Date(value.signalledAt.getTime()) });
}
