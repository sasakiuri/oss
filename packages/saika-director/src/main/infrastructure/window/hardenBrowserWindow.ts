// SPDX-License-Identifier: Apache-2.0
import { protectWindow } from '@sasakiuri/saika-platform/window';
import type { BrowserWindow } from 'electron';

import type { BoardType } from '@/shared/types/BoardWindowConfig';

/** Copy buttons are used for operator references and transferring protest or appeal form entries. */
export function hardenBrowserWindow(window: BrowserWindow, role: 'operator' | BoardType): void {
  protectWindow(window, { allowClipboardWrite: role === 'operator' || role === 'protest-print' });
}
