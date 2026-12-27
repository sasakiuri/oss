// SPDX-License-Identifier: Apache-2.0
import { isCurrentMainFrame } from '@sasakiuri/saika-platform/window';

import type { IpcWindowAccess } from '@/main/shared-infra/ipc/IpcRouter';
import { boardQueryAllowed } from '@/shared/ipc/boardChannels';
import type {
  FiringPointAssignmentListResponse,
  ParticipantListResponse,
} from '@/shared/ipc/contracts/championship.contract';
import type { LaneControlDto } from '@/shared/ipc/contracts/laneControl.contract';
import { directorBridgeContracts as contracts } from '@/shared/ipc/directorBridgeContracts';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

import { boardClock } from './boardClock';
import type { WindowManager } from './WindowManager';

export { boardClock } from './boardClock';

type AccessDecision = ReturnType<IpcWindowAccess>;
type RelayParticipants = (eventId: string, relay: number) => ReadonlySet<string>;
type FindProtest = (id: string) => { parentProtestId: string | null; scopeType: string; scopeId: string } | null;

function boardLanes(config: BoardWindowConfig, data: unknown): LaneControlDto[] {
  const lanes = data as LaneControlDto[];
  if (config.type === 'score-sheet-print') {
    const selected = new Set(config.laneIds);
    return lanes.filter((lane) => selected.has(lane.id));
  }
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

function canReadScoreSheets(assigned: BoardWindowConfig['laneIds'], requested: unknown): boolean {
  if (!assigned || !Array.isArray(requested) || !requested.length || requested.length > assigned.length) return false;
  const selected = new Set(assigned);
  return (
    new Set(requested).size === requested.length && requested.every((id) => typeof id === 'string' && selected.has(id))
  );
}

/** Event and round checks precede any relay lookup. Only qualification lists can read the roster. */
function resultAccess(
  config: BoardWindowConfig,
  channel: string,
  input: Record<string, unknown>,
  relayParticipants: RelayParticipants,
): AccessDecision {
  if (!config.eventId || input.eventId !== config.eventId) return false;
  const { results, resultPublication, teamResults, championship } = contracts;
  const final = config.round === 'Final';
  if (channel === resultPublication.channels.getBoardSnapshot)
    return input.resultScope === (final ? 'FINAL' : 'QUALIFICATION');
  if (channel === resultPublication.channels.getPrintableList)
    return !final && input.relayNumber === config.relayNumber;
  if (channel === results.channels.getFinalByEvent || channel === teamResults.channels.getMixedFinal) return final;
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
}

/** Apply the window's record limits and project replies only for channels its board type admits. */
function boardAccess(
  config: BoardWindowConfig,
  channel: string,
  payload: unknown,
  findProtest: FindProtest,
  relayParticipants: RelayParticipants,
): AccessDecision {
  if (!boardQueryAllowed(config.type, channel)) return false;
  const { board, mqtt, laneControl, championship } = contracts;
  if (channel === board.channels.getConfig || channel === board.channels.getLiveRanking) return true;
  if (channel === board.channels.getSpectatorClock) return !!config.spectatorRunId;
  if (channel === mqtt.channels.getControlState) return (data) => boardClock(config, data);
  if (channel === laneControl.channels.getAll) return (data) => boardLanes(config, data);
  if (channel === championship.channels.getCompetitionTypes) return config.round !== 'Final';
  if (!payload || typeof payload !== 'object') return false;
  const input = payload as Record<string, unknown>;
  switch (config.type) {
    case 'score-sheet-print':
      return canReadScoreSheets(config.laneIds, input.laneIds);
    case 'incident-report-print':
      return !!config.reportId && input.reportId === config.reportId;
    case 'est-backup-source-print':
      return !!config.sourceId && input.sourceId === config.sourceId;
    case 'protest-print':
      return canReadProtest(findProtest, config.protestId, input.caseId);
    case 'results-list-print':
    case 'results-board':
      return resultAccess(config, channel, input, relayParticipants);
    default:
      return false;
  }
}

/** Window roles apply even when the venue does not require operator sign-in. */
export function directorWindowAccess(
  windows: Pick<WindowManager, 'findWindowIdByWebContents' | 'getWindowConfig'>,
  findProtest: FindProtest,
  relayParticipants: RelayParticipants,
): IpcWindowAccess {
  return (event, channel, kind, payload) => {
    if (!isCurrentMainFrame(event)) return false;
    const id = windows.findWindowIdByWebContents(event.sender);
    if (id === 'main') return true;
    if (!id || kind !== 'query') return false;
    const config = windows.getWindowConfig(id);
    return config ? boardAccess(config, channel, payload, findProtest, relayParticipants) : false;
  };
}
