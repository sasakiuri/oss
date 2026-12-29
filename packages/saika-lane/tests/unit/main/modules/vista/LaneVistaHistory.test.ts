// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { vistaSessionWindow } from '@/main/modules/vista/application/LaneVistaHistory';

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
