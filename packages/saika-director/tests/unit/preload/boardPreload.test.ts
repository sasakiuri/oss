// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { exposeWindowApi } from '@/preload/exposeWindowApi';
import type { BoardType } from '@/shared/types/BoardWindowConfig';

const expose = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: expose }, ipcRenderer: {} }));

const method = expect.any(Function);
const board = { getConfig: method };
const on = {
  boardLanesChanged: method,
  laneTimerTick: method,
  laneTimerExpired: method,
  mqttControlStateChanged: method,
};
const mqtt = { getControlState: method };
const live = { mqtt, on, laneControl: { getAll: method } };

// Keep these expectations independent of the filters used by both the preload and the main process.
const surfaces = {
  'target-board': live,
  'final-board': live,
  'ranking-board': { board: { ...board, getLiveRanking: method, getSpectatorClock: method }, mqtt, on },
  'results-board': {
    resultPublication: { getBoardSnapshot: method },
    results: { getByEvent: method, getByRelay: method, getFinalByEvent: method },
    teamResults: { getMixedFinal: method },
  },
  'score-sheet-print': { laneControl: { getAll: method, getScoreSheets: method } },
  'results-list-print': {
    resultPublication: { getPrintableList: method },
    results: { getFinalByEvent: method },
    championship: { getParticipants: method, getFiringPointAssignments: method, getCompetitionTypes: method },
  },
  'incident-report-print': { incidentReports: { getById: method } },
  'protest-print': { protests: { getById: method } },
  'est-backup-source-print': { estBackupVerification: { getSource: method } },
} satisfies Record<BoardType, object>;

const operator = '--saika-director-operator';
const target = '--saika-director-board=target-board';

describe('Director board preload', () => {
  beforeEach(() => {
    expose.mockClear();
  });

  it('refuses to start the preload when no role is supplied', async () => {
    await expect(import('@/preload/preload')).rejects.toThrow('Missing or ambiguous window role');
    expect(expose).not.toHaveBeenCalled();
  });

  it.each(Object.entries(surfaces))('exposes only the reads and events assigned to %s', (type, allowed) => {
    exposeWindowApi(['app', '--saika-director-board=' + type]);
    expect(expose.mock.calls).toStrictEqual([
      ['electronAPI', { appVersion: expect.any(String), board, on: {}, ...allowed }],
    ]);
  });

  it.each([
    { args: [] },
    { args: ['--saika-director-board'] },
    { args: ['--saika-director-board='] },
    { args: ['--saika-director-board=unknown'] },
    { args: ['--saika-director-board=constructor'] },
    { args: [operator, operator] },
    { args: [operator, '--saika-director-board'] },
    { args: [operator, target] },
    { args: [target, operator] },
    { args: [target, '--saika-director-board=final-board'] },
  ])('exposes nothing for missing, invalid or conflicting window roles ($args)', ({ args }) => {
    expect(() => exposeWindowApi(['app', ...args])).toThrow(/window role|board type/);
    expect(expose).not.toHaveBeenCalled();
  });
});
