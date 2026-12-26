// SPDX-License-Identifier: Apache-2.0
import { useBusyAction } from '@/renderer/presentation/hooks/useBusyAction';
import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { vistaService } from '@/renderer/services/vistaService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { LaneVistaStatus } from '@/shared/ipc/contracts/vista.contract';

/**
 * The Vista sharing status, read on mount, and the commands that answer with the new status. Commands need a
 * status, so a failed read stays the only error until one has loaded.
 */
export function useVistaSettingsPanel() {
  const status = useLoadedValue(() => vistaService.getStatus(), []);
  const { busy, error, run } = useBusyAction();
  const update = (change: () => Promise<LaneVistaStatus>) =>
    run(async () => {
      status.set(await change());
    });
  const toggle = () => update(() => vistaService.setEnabled({ enabled: !status.value?.enabled }));
  const resetPairing = () => update(() => vistaService.resetPairing({}));
  const readError = status.error === null ? null : errorMessage(status.error);
  return { status: status.value, busy, error: error ?? readError, toggle, resetPairing };
}
