// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from 'react';

import { subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';
import { windowService } from '@/renderer/services/windowService';

export interface UseTitleBarResult {
  isMaximized: boolean;
  isFullscreen: boolean;
  handleMinimize: () => void;
  handleMaximize: () => void;
  handleClose: () => void;
  handleToggleFullscreen: () => Promise<void>;
}

/** Toggles fullscreen; a failure leaves the window as it is. */
export async function toggleFullscreen(): Promise<void> {
  try {
    await windowService.toggleFullscreen();
  } catch {
    // Fullscreen toggle failure — silently handled
  }
}

export function useTitleBar(): UseTitleBarResult {
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // A fullscreen event newer than the window state read wins over the read; a failed read is non-critical.
  useEffect(
    () =>
      subscribeThenQuery(window.electronAPI.on.fullscreenChanged, windowService.getWindowState, {
        onEvent: (state) => setIsFullscreen(state.isFullscreen),
        onReply: (state, superseded) => {
          setIsMaximized(state.isMaximized);
          if (!superseded) setIsFullscreen(state.isFullscreen);
        },
      }),
    [],
  );

  const handleMinimize = useCallback(() => {
    windowService.minimize().catch(() => {});
  }, []);

  const handleMaximize = useCallback(() => {
    windowService
      .maximize()
      .then((state) => setIsMaximized(state.isMaximized))
      .catch(() => {});
  }, []);

  const handleClose = useCallback(() => {
    windowService.close().catch(() => {});
  }, []);

  return {
    isMaximized,
    isFullscreen,
    handleMinimize,
    handleMaximize,
    handleClose,
    handleToggleFullscreen: toggleFullscreen,
  };
}
