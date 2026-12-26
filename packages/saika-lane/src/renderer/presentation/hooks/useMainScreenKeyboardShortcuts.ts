// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import type { SettingsTab } from '@/renderer/presentation/components/SettingsModal';
import { SHORTCUTS } from '@/renderer/presentation/constants/shortcuts';
import { isEditableShortcutTarget } from '@/renderer/presentation/utils/keyboardShortcuts';
import type { ZoomMode } from '@/renderer/presentation/utils/zoomCalculator';

interface UseMainScreenKeyboardShortcutsParams {
  onZoomClick: () => void;
  setZoomMode: React.Dispatch<React.SetStateAction<ZoomMode>>;
  setSettingsInitialTab: (tab: SettingsTab) => void;
  setIsSettingsModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

/**
 * Hook that manages keyboard shortcuts for MainScreen.
 *
 * - Numpad6: Cycle zoom mode
 * - Numpad5: Auto zoom
 * - NumpadDecimal: Toggle settings modal (the modal closes itself on Escape)
 */
export function useMainScreenKeyboardShortcuts({
  onZoomClick,
  setZoomMode,
  setSettingsInitialTab,
  setIsSettingsModalOpen,
}: UseMainScreenKeyboardShortcutsParams): void {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableShortcutTarget(event.target)) {
        return;
      }

      if (event.code === SHORTCUTS.ZOOM) {
        event.preventDefault();
        onZoomClick();
        return;
      }

      if (event.code === SHORTCUTS.AUTO_ZOOM) {
        event.preventDefault();
        setZoomMode('AUTO');
        return;
      }

      if (event.code === SHORTCUTS.SETTINGS) {
        event.preventDefault();
        setSettingsInitialTab('general');
        setIsSettingsModalOpen((prev) => !prev);
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onZoomClick, setZoomMode, setSettingsInitialTab, setIsSettingsModalOpen]);
}
