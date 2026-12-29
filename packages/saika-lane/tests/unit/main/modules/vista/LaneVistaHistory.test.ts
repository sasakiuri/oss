// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createVistaShotHistory, vistaSessionWindow } from '@/main/modules/vista/application/LaneVistaHistory';

describe('Vista session window', () => {
  const start = { sessionId: 'initial', stage: 0 };
  const first = { sessionId: 'z', stage: 1 };
  const second = { sessionId: 'a', stage: 2 };
  const last = { sessionId: 'final', stage: 3 };

  it('distinguishes a missing first stage from an uninterrupted run', () => {
    expect(vistaSessionWindow([first, second], [null, null])).toEqual({
      historyLinks: [first, second],
      epochPrefix: null,
      includesStart: false,
    });
    expect(vistaSessionWindow([start, first], [null, null])).toEqual({
      historyLinks: [start, first],
      epochPrefix: null,
      includesStart: true,
    });
  });

  it('keeps every reset in the generation but displays history from the latest reset only', () => {
    const markers = JSON.stringify([
      ['a', 'epoch-2'],
      ['z', 'epoch-1'],
    ]);
    const digest = createHash('sha256').update(markers).digest('base64url');
    const prefix = `reset:${digest}:`;
    expect(vistaSessionWindow([start, first, second, last], [null, 'epoch-1', 'epoch-2', null])).toEqual({
      historyLinks: [second, last],
      epochPrefix: prefix,
      includesStart: true,
    });
    expect(vistaSessionWindow([second, first], ['epoch-2', 'epoch-1'])).toEqual({
      historyLinks: [first],
      epochPrefix: prefix,
      includesStart: true,
    });
  });
});

describe('Vista shot history', () => {
  it('keeps saved positions and rounds across windows unless the session has stronger evidence', () => {
    const sessionHistory = createVistaShotHistory(
      [
        { id: 'previous', stage: 1, series: 0, mode: 'shoot-off' },
        { id: 'corrected', stage: 0, series: 2, mode: 'shoot-off' },
        { id: 'unassigned', stage: null, series: null, mode: 'match' },
        { id: 'elsewhere', stage: 2, series: 1, mode: 'shoot-off' },
      ],
      { recordedShotIds: ['previous', 'corrected', 'new'], iteration: 4 },
    );
    const observed = new Map([['corrected', { stage: 3, series: 2 }]]);
    const selected = sessionHistory(
      ['previous', 'corrected', 'unassigned', 'new'],
      observed,
      new Map([['corrected', 1]]),
    );
    expect([...selected.shotContexts]).toEqual([
      ['previous', { stage: 1, series: 0 }],
      ['corrected', { stage: 3, series: 2 }],
    ]);
    expect([...selected.shootOffSeries]).toEqual([
      ['previous', 0],
      ['corrected', 0],
      ['new', 3],
    ]);
    const other = sessionHistory(['corrected'], new Map(), new Map());
    expect(other.shotContexts.get('corrected')).toEqual({ stage: 0, series: 2 });
    expect(other.shootOffSeries.get('corrected')).toBe(2);
  });

  it('uses the last complete position of each shot independently of the last shoot-off round', () => {
    const sessionHistory = createVistaShotHistory(
      [
        { id: 'shot', stage: 1, series: 0, mode: 'match' },
        { id: 'shot', stage: 2, series: 1, mode: 'match' },
        { id: 'shot', stage: null, series: 3, mode: 'shoot-off' },
      ],
      null,
    );
    const selected = sessionHistory(['shot'], new Map(), new Map());
    expect(selected.shotContexts.get('shot')).toEqual({ stage: 2, series: 1 });
    expect(selected.shootOffSeries.get('shot')).toBe(3);
  });
});
