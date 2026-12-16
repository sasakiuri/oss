// SPDX-License-Identifier: MIT
import { useUpdateStore } from '@/renderer/presentation/stores/updateStore';
import { updateService } from '@/renderer/services/updateService';
import { errorMessage } from '@/shared/errors/errorMessage';

/** The application update state and its check and install commands, which report to the dialog's action error. */
export function useUpdateStatusPanel(onActionError: (message: string | null) => void) {
  const updateState = useUpdateStore((state) => state);

  const checkForUpdates = async () => {
    try {
      onActionError(null);
      await updateService.checkForUpdates();
    } catch (err) {
      onActionError(errorMessage(err));
    }
  };

  const quitAndInstall = async () => {
    try {
      onActionError(null);
      await updateService.quitAndInstall();
    } catch (err) {
      onActionError(errorMessage(err));
    }
  };

  return { updateState, checkForUpdates, quitAndInstall };
}
