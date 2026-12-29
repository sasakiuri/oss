// SPDX-License-Identifier: Apache-2.0
import type { BoardType } from './contracts/board.contract';
import { eventsContract } from './contracts/events.contract';
import { directorBridgeContracts as contracts } from './directorBridgeContracts';

export const OPERATOR_ARGUMENT = '--saika-director-operator';
export const BOARD_SWITCH = '--saika-director-board';
export const BOARD_ARGUMENT = BOARD_SWITCH + '=';

const { board, mqtt, laneControl, resultPublication, results, championship } = contracts;
const live = [laneControl.channels.getAll, mqtt.channels.getControlState];
const queries: Record<BoardType, readonly string[]> = {
  'target-board': live,
  'final-board': live,
  'ranking-board': [board.channels.getLiveRanking, board.channels.getSpectatorClock, mqtt.channels.getControlState],
  'results-board': [
    resultPublication.channels.getBoardSnapshot,
    results.channels.getByEvent,
    results.channels.getByRelay,
    results.channels.getFinalByEvent,
    contracts.teamResults.channels.getMixedFinal,
  ],
  'score-sheet-print': [laneControl.channels.getScoreSheets, laneControl.channels.getAll],
  'results-list-print': [
    resultPublication.channels.getPrintableList,
    championship.channels.getParticipants,
    championship.channels.getFiringPointAssignments,
    championship.channels.getCompetitionTypes,
    results.channels.getFinalByEvent,
  ],
  'incident-report-print': [contracts.incidentReports.channels.getById],
  'protest-print': [contracts.protests.channels.getById],
  'est-backup-source-print': [contracts.estBackupVerification.channels.getSource],
};

export function isBoardType(value: string): value is BoardType {
  return Object.hasOwn(queries, value);
}

export function boardQueryAllowed(type: BoardType, channel: string): boolean {
  return channel === board.channels.getConfig || queries[type].includes(channel);
}

const events = eventsContract.channels;
const liveEvents: readonly string[] = [
  events.boardLanesChanged,
  events.laneTimerTick,
  events.laneTimerExpired,
  events.mqttControlStateChanged,
];

export function boardEventAllowed(type: BoardType, channel: string): boolean {
  return (
    (type === 'ranking-board' || type === 'target-board' || type === 'final-board') && liveEvents.includes(channel)
  );
}
