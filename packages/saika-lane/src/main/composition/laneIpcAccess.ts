// SPDX-License-Identifier: Apache-2.0
import { isCurrentMainFrame } from '@sasakiuri/saika-platform/window';
import type { BrowserWindow } from 'electron';

import type { PrintWindowService } from '@/main/modules/report/infra/PrintWindowService';
import type { LaneIpcAccess } from '@/main/shared-infra/ipc/IpcRouter';
import { reportContract } from '@/shared/ipc/contracts/report.contract';

/** Bind privileges to the windows created by main, independently of renderer arguments and URLs. */
export function laneIpcAccess(
  mainWindow: BrowserWindow,
  printing: Pick<PrintWindowService, 'contextFor'>,
): LaneIpcAccess {
  return (event, channel, payload) => {
    if (mainWindow.isDestroyed() || !isCurrentMainFrame(event)) return false;

    const { sender } = event;
    const { getScoreSheet, printReady } = reportContract.channels;
    if (sender === mainWindow.webContents) return channel !== printReady;
    const context = printing.contextFor(sender);
    if (!context) return false;
    if (channel === printReady) return context.direct;
    if (channel !== getScoreSheet) return false;
    const input = reportContract.procedures.getScoreSheet.input.safeParse(payload);
    return input.success && input.data.sessionId === context.sessionId;
  };
}
