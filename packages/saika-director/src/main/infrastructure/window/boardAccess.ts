// SPDX-License-Identifier: Apache-2.0
import type { IpcWindowAccess } from '@/main/shared-infra/ipc/IpcRouter';
import { boardQueryAllowed } from '@/shared/ipc/boardChannels';
import type {
  FiringPointAssignmentListResponse,
  ParticipantListResponse,
} from '@/shared/ipc/contracts/championship.contract';
import type { LaneControlDto } from '@/shared/ipc/contracts/laneControl.contract';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts/mqtt.contract';
import { directorBridgeContracts as contracts } from '@/shared/ipc/directorBridgeContracts';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

import type { WindowManager } from './WindowManager';

type FindProtest = (id: string) => { parentProtestId: string | null; scopeType: string; scopeId: string } | null;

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

function boardLanes(config: BoardWindowConfig, data: unknown): LaneControlDto[] {
  const lanes = data as LaneControlDto[];
  if (config.type === 'score-sheet-print') return lanes.filter((lane) => config.laneIds?.includes(lane.id));
  if (config.type === 'final-board') return lanes.filter((lane) => lane.roundType === 'Final');
  const range = config.laneRange;
  if (!range) return [];
  return lanes
    .filter((lane) => lane.channel >= range.from && lane.channel <= range.to)
    .sort((left, right) => left.channel - right.channel)
    .slice(0, 8);
}

function canReadProtest(find: FindProtest, assigned: string | undefined, requested: unknown): boolean {
  if (!assigned || typeof requested !== 'string') return false;
  if (assigned === requested) return true;
  // An appeal sheet also prints its original protest. Derive the relationship from the store.
  const appeal = find(assigned);
  if (!appeal || appeal.parentProtestId !== requested) return false;
  const parent = find(requested);
  return !!parent && parent.scopeType === appeal.scopeType && parent.scopeId === appeal.scopeId;
}

/** Window roles apply even when the venue does not require operator sign-in. */
export function directorWindowAccess(
  windows: Pick<WindowManager, 'findWindowIdByWebContents' | 'getWindowConfig'>,
  findProtest: FindProtest,
  relayParticipants: (eventId: string, relay: number) => ReadonlySet<string>,
): IpcWindowAccess {
  return ({ sender, senderFrame }, channel, kind, payload) => {
    if (
      sender.isDestroyed() ||
      !senderFrame ||
      senderFrame.isDestroyed() ||
      senderFrame.detached ||
      senderFrame !== sender.mainFrame
    )
      return false;
    const id = windows.findWindowIdByWebContents(sender);
    if (id === 'main') return true;
    if (!id || kind !== 'query') return false;
    const config = windows.getWindowConfig(id);
    if (!config || !boardQueryAllowed(config.type, channel)) return false;

    const { board, mqtt, laneControl, results, resultPublication, championship } = contracts;
    if (channel === board.channels.getConfig || channel === board.channels.getLiveRanking) return true;
    if (channel === board.channels.getSpectatorClock) return !!config.spectatorRunId;
    if (channel === mqtt.channels.getControlState) return (data) => boardClock(config, data);
    if (channel === laneControl.channels.getAll) return (data) => boardLanes(config, data);
    const final = config.round === 'Final';
    if (channel === championship.channels.getCompetitionTypes) return !final;
    if (!payload || typeof payload !== 'object') return false;
    const input = payload as Record<string, unknown>;
    switch (config.type) {
      case 'score-sheet-print':
        return (
          Array.isArray(input.laneIds) &&
          input.laneIds.length > 0 &&
          input.laneIds.length <= (config.laneIds?.length ?? 0) &&
          new Set(input.laneIds).size === input.laneIds.length &&
          input.laneIds.every((laneId) => typeof laneId === 'string' && config.laneIds?.includes(laneId))
        );
      case 'incident-report-print':
        return !!config.reportId && input.reportId === config.reportId;
      case 'est-backup-source-print':
        return !!config.sourceId && input.sourceId === config.sourceId;
      case 'protest-print':
        return canReadProtest(findProtest, config.protestId, input.caseId);
      case 'results-list-print':
      case 'results-board':
        if (!config.eventId || input.eventId !== config.eventId) return false;
        if (channel === resultPublication.channels.getBoardSnapshot)
          return input.resultScope === (final ? 'FINAL' : 'QUALIFICATION');
        if (channel === resultPublication.channels.getPrintableList)
          return !final && input.relayNumber === config.relayNumber;
        if (channel === results.channels.getFinalByEvent || channel === contracts.teamResults.channels.getMixedFinal)
          return final;
        if (final) return false;
        if (channel === results.channels.getByEvent || channel === results.channels.getByRelay) return true;
        if (channel === championship.channels.getFiringPointAssignments) {
          if (config.relayNumber === undefined) return true;
          return (data) => ({
            assignments: (data as FiringPointAssignmentListResponse).assignments.filter(
              (row) => row.relayNumber === config.relayNumber,
            ),
          });
        }
        if (channel === championship.channels.getParticipants) {
          if (config.relayNumber === undefined) return true;
          const ids = relayParticipants(config.eventId, config.relayNumber);
          return (data) => ({
            participants: (data as ParticipantListResponse).participants.filter((row) => ids.has(row.id)),
          });
        }
        return false;
      default:
        return false;
    }
  };
}
