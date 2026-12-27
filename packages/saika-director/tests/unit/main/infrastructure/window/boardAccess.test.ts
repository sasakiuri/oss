// SPDX-License-Identifier: Apache-2.0
import type { IpcMainInvokeEvent } from 'electron';
import { describe, expect, it } from 'vitest';

import { boardClock, directorWindowAccess } from '@/main/infrastructure/window/boardAccess';
import { directorBridgeContracts as contracts } from '@/shared/ipc/directorBridgeContracts';
import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';

const {
  board,
  laneControl,
  mqtt,
  results,
  resultPublication,
  championship,
  protests,
  incidentReports,
  estBackupVerification,
} = contracts;

function accessFor(config: BoardWindowConfig) {
  const frame = { detached: false, isDestroyed: () => false };
  const event = {
    sender: { mainFrame: frame, isDestroyed: () => false },
    senderFrame: frame,
  } as unknown as IpcMainInvokeEvent;
  const access = directorWindowAccess(
    {
      findWindowIdByWebContents: () => 'secondary',
      getWindowConfig: () => config,
    },
    (id) => ({
      parentProtestId: id === 'appeal' || id === 'unrelated' ? 'parent' : null,
      scopeType: 'EVENT',
      scopeId: id === 'unrelated' ? 'outside' : 'assigned',
    }),
    (eventId, relay) => new Set(eventId === 'assigned' && relay === 2 ? ['second'] : []),
  );
  return (channel: string, input?: unknown, kind: 'query' | 'command' = 'query') => access(event, channel, kind, input);
}

describe('Director board access', () => {
  it('denies every command, unknown operation and unrelated query for a secondary window', () => {
    const allows = accessFor({ type: 'ranking-board' });
    expect(allows(board.channels.getConfig)).toBe(true);
    expect(allows(board.channels.getLiveRanking)).toBe(true);
    expect(allows(board.channels.getSpectatorClock)).toBe(false);
    expect(accessFor({ type: 'ranking-board', spectatorRunId: 'run' })(board.channels.getSpectatorClock)).toBe(true);
    expect(allows(laneControl.channels.getAll)).toBe(false);
    expect(allows('future:read')).toBe(false);
    for (const contract of Object.values(contracts)) {
      const channels: Record<string, string> = contract.channels;
      for (const [name] of Object.entries(contract.procedures).filter(([, proc]) => proc.kind === 'command')) {
        expect(allows(channels[name]!, undefined, 'command')).toBe(false);
      }
    }
  });

  it.each([
    [undefined, 'active', [{ competitionId: 'active' }]],
    ['selected', 'selected', [{ competitionId: 'selected' }]],
    ['missing', 'missing', []],
  ] as const)('uses the same public clock for queries and broadcasts when selecting %s', (selection, id, rows) => {
    const config: BoardWindowConfig = { type: 'ranking-board', competitionId: selection };
    const project = accessFor(config)(mqtt.channels.getControlState);
    if (typeof project !== 'function') throw new Error('Missing clock projection');
    const snapshot = {
      activeCompetitionId: 'active',
      connected: true,
      competitions: [{ competitionId: 'active' }, { competitionId: 'selected' }],
      brokerUrl: 'private',
      lanes: [{ id: 'private' }],
      lastCommand: 'private',
    };
    const expected = {
      activeCompetitionId: id,
      connected: true,
      competitions: rows,
      brokerUrl: null,
      lanes: [],
      lastCommand: null,
    };
    expect(project(snapshot)).toEqual(expected);
    expect(boardClock(config, snapshot)).toEqual(expected);
  });

  it('limits target, final and print reads to displayed rows and selected sheets', () => {
    const lanes = [
      { id: 'one', channel: 1 },
      { id: 'two', channel: 2, roundType: 'Final' },
    ];
    const project = (config: BoardWindowConfig) => {
      const select = accessFor(config)(laneControl.channels.getAll);
      if (typeof select !== 'function') throw new Error('Missing Lane projection');
      return select(lanes);
    };
    expect(project({ type: 'target-board', laneRange: { from: 1, to: 1 } })).toEqual([lanes[0]]);
    expect(project({ type: 'final-board' })).toEqual([lanes[1]]);
    expect(project({ type: 'score-sheet-print', laneIds: ['one'] })).toEqual([lanes[0]]);
    const print = accessFor({ type: 'score-sheet-print', laneIds: ['one'] });
    expect(print(laneControl.channels.getScoreSheets, { laneIds: ['one'] })).toBe(true);
    expect(print(laneControl.channels.getScoreSheets, { laneIds: ['one', 'two'] })).toBe(false);
    expect(print(laneControl.channels.getScoreSheets, { laneIds: ['one', 'one'] })).toBe(false);
    expect(
      accessFor({ type: 'score-sheet-print', laneIds: ['one', 'two'] })(laneControl.channels.getScoreSheets, {
        laneIds: ['one', 'one'],
      }),
    ).toBe(false);
    expect(print(mqtt.channels.getControlState)).toBe(false);
  });

  it('checks event, round and relay before returning result or print data', () => {
    const eventId = 'assigned';
    const summary = resultPublication.channels.getBoardSnapshot;
    const final = accessFor({ type: 'results-board', eventId, round: 'Final' });
    expect(final(summary, { eventId, resultScope: 'FINAL' })).toBe(true);
    expect(final(summary, { eventId, resultScope: 'QUALIFICATION' })).toBe(false);
    expect(final(summary, { eventId: 'other', resultScope: 'FINAL' })).toBe(false);
    expect(final(results.channels.getByEvent, { eventId })).toBe(false);
    expect(final(results.channels.getFinalByEvent, { eventId })).toBe(true);
    const print = accessFor({ type: 'results-list-print', eventId, relayNumber: 2 });
    const printable = resultPublication.channels.getPrintableList;
    expect(print(printable, { eventId, relayNumber: 2 })).toBe(true);
    expect(print(printable, { eventId, relayNumber: 3 })).toBe(false);
    expect(print(printable, { eventId })).toBe(false);
    expect(print(championship.channels.getParticipants, { eventId: 'other' })).toBe(false);
    const participants = print(championship.channels.getParticipants, { eventId });
    const assignments = print(championship.channels.getFiringPointAssignments, { eventId });
    if (typeof participants !== 'function' || typeof assignments !== 'function')
      throw new Error('Missing relay filter');
    expect(participants({ participants: [{ id: 'first' }, { id: 'second' }] })).toEqual({
      participants: [{ id: 'second' }],
    });
    expect(assignments({ assignments: [{ relayNumber: 1 }, { relayNumber: 2 }] })).toEqual({
      assignments: [{ relayNumber: 2 }],
    });
    const all = accessFor({ type: 'results-list-print', eventId });
    expect(all(championship.channels.getParticipants, { eventId })).toBe(true);
    const finalPrint = accessFor({ type: 'results-list-print', eventId, round: 'Final' });
    expect(finalPrint(championship.channels.getParticipants, { eventId })).toBe(false);
    expect(finalPrint(championship.channels.getFiringPointAssignments, { eventId })).toBe(false);
  });

  it('allows only the assigned record and the verified parent of an appeal', () => {
    const incident = accessFor({ type: 'incident-report-print', reportId: 'assigned' });
    const source = accessFor({ type: 'est-backup-source-print', sourceId: 'assigned' });
    const appeal = accessFor({ type: 'protest-print', protestId: 'appeal' });
    expect(incident(incidentReports.channels.getById, { reportId: 'assigned' })).toBe(true);
    expect(incident(incidentReports.channels.getById, { reportId: 'other' })).toBe(false);
    expect(source(estBackupVerification.channels.getSource, { sourceId: 'assigned' })).toBe(true);
    expect(source(estBackupVerification.channels.getSource, { sourceId: 'other' })).toBe(false);
    expect(source(incidentReports.channels.getById, { reportId: 'assigned' })).toBe(false);
    expect(appeal(protests.channels.getById, { caseId: 'appeal' })).toBe(true);
    expect(appeal(protests.channels.getById, { caseId: 'parent' })).toBe(true);
    expect(appeal(protests.channels.getById, { caseId: 'other' })).toBe(false);
    const outside = accessFor({ type: 'protest-print', protestId: 'unrelated' });
    expect(outside(protests.channels.getById, { caseId: 'parent' })).toBe(false);
  });
});
