// SPDX-License-Identifier: Apache-2.0
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import { describe, expect, it } from 'vitest';

import { laneIpcAccess } from '@/main/composition/laneIpcAccess';
import { reportContract } from '@/shared/ipc/contracts/report.contract';

const { getScoreSheet, printReady, listPrinters, openPrintWindow } = reportContract.channels;

function setup() {
  const frame = { isDestroyed: () => false, detached: false };
  const contents = () => ({ id: 42, mainFrame: { ...frame }, isDestroyed: () => false }) as unknown as WebContents;
  const operator = contents();
  const preview = contents();
  const printer = contents();
  const other = contents();
  const main = { webContents: operator, isDestroyed: () => false };
  const allows = laneIpcAccess(main as BrowserWindow, {
    contextFor: (sender) =>
      sender === preview || sender === printer ? { sessionId: 'assigned', direct: sender === printer } : null,
  });
  const event = (sender: WebContents) => ({ sender, senderFrame: sender.mainFrame }) as IpcMainInvokeEvent;
  return { main, allows, operator, preview, printer, other, event };
}

describe('Lane IPC window access', () => {
  it('uses the actual operator window even when another sender has the same numeric ID', () => {
    const { main, allows, operator, other, event } = setup();
    expect(allows(event(operator), listPrinters, undefined)).toBe(true);
    expect(allows(event(operator), printReady, {})).toBe(false);
    expect(allows(event(other), listPrinters, undefined)).toBe(false);
    expect(allows(event(other), getScoreSheet, { sessionId: 'assigned' })).toBe(false);
    main.isDestroyed = () => true;
    expect(allows(event(operator), listPrinters, undefined)).toBe(false);
  });

  it('rejects missing, destroyed, detached and child frames before using window permissions', () => {
    const { allows, operator, other, event } = setup();
    const request = event(operator);
    expect(allows({ ...request, senderFrame: null }, listPrinters, undefined)).toBe(false);
    expect(allows({ ...request, senderFrame: other.mainFrame }, listPrinters, undefined)).toBe(false);
    Object.assign(operator.mainFrame, { detached: true });
    expect(allows(request, listPrinters, undefined)).toBe(false);
    Object.assign(operator.mainFrame, { detached: false, isDestroyed: () => true });
    expect(allows(request, listPrinters, undefined)).toBe(false);
    Object.assign(operator.mainFrame, { isDestroyed: () => false });
    operator.isDestroyed = () => true;
    expect(allows(request, listPrinters, undefined)).toBe(false);
  });

  it('limits a print renderer to the session selected by main and its own direct print signal', () => {
    const { allows, preview, printer, event } = setup();
    for (const window of [preview, printer]) {
      const request = event(window);
      expect(allows(request, getScoreSheet, { sessionId: 'assigned' })).toBe(true);
      expect(allows(request, getScoreSheet, { sessionId: 'other' })).toBe(false);
      expect(allows(request, getScoreSheet, null)).toBe(false);
      for (const channel of [listPrinters, openPrintWindow, 'settings:saveAppSettings', 'future:command']) {
        expect(allows(request, channel, { sessionId: 'assigned' })).toBe(false);
      }
      expect(allows(request, printReady, {})).toBe(window === printer);
    }
  });
});
