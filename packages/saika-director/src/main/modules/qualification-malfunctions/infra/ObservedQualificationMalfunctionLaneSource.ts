import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import type {
  IQualificationMalfunctionLaneSource,
  QualificationMalfunctionLaneState,
} from '../domain/IQualificationMalfunctionLaneSource';

type ControlLane = MqttControlSnapshotDto['lanes'][number];

/** The Lanes of the latest MQTT control state, observed through the control-state event boundary. */
export class ObservedQualificationMalfunctionLaneSource implements IQualificationMalfunctionLaneSource {
  private lanes = new Map<string, ControlLane>();

  observe(snapshot: MqttControlSnapshotDto): void {
    this.lanes = new Map(snapshot.lanes.map((lane) => [lane.laneId, lane]));
  }

  find(laneId: string, competitionId: string): QualificationMalfunctionLaneState | null {
    const lane = this.lanes.get(laneId);
    if (!lane) return null;
    const assignment = lane.assignment?.competitionId === competitionId ? lane.assignment : null;
    const state = lane.competitionState?.competitionId === competitionId ? lane.competitionState : null;
    return {
      firingPointNumber: lane.firingPointNumber,
      participantId: assignment?.athlete?.id ?? null,
      stageIndex: state?.currentStage.index ?? null,
      seriesIndex: state?.currentSeries.index ?? null,
      recordedShots: state?.currentSeries.shotsRecorded ?? null,
    };
  }
}
