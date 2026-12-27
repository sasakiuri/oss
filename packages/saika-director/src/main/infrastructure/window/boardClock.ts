// SPDX-License-Identifier: Apache-2.0
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts/mqtt.contract';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

/** The range clock uses only the selected competition, never the broker address, Lane evidence or operator commands. */
export function boardClock(config: BoardWindowConfig, data: unknown): MqttControlSnapshotDto {
  const snapshot = data as MqttControlSnapshotDto;
  const activeCompetitionId = config.competitionId ?? snapshot.activeCompetitionId;
  return {
    activeCompetitionId,
    connected: snapshot.connected,
    competitions: snapshot.competitions.filter((entry) => entry.competitionId === activeCompetitionId),
    brokerUrl: null,
    lanes: [],
    lastCommand: null,
  };
}
