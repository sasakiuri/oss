import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { equipmentRegistryService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { EquipmentRegistryWorkspace } from '@/shared/ipc/contracts';

type Input<F extends (input: never) => unknown> = Parameters<F>[0];

/**
 * Commands of the equipment register. Each stores the workspace it returns; `onSaved` runs with it right after. Each
 * resolves `true` when it succeeded.
 */
export interface EquipmentRegistryCommands {
  /** Reads the register again as a command: busy while it runs, and its failure is a command error. */
  reload: () => Promise<boolean>;
  saveEquipment: (
    input: Input<typeof equipmentRegistryService.saveEquipment>,
    onSaved: (workspace: EquipmentRegistryWorkspace) => void,
  ) => Promise<boolean>;
  recordCalibration: (input: Input<typeof equipmentRegistryService.recordCalibration>) => Promise<boolean>;
  recordInspection: (input: Input<typeof equipmentRegistryService.recordInspection>) => Promise<boolean>;
  withdraw: (input: Input<typeof equipmentRegistryService.withdraw>) => Promise<boolean>;
}

/**
 * Owns the equipment register of one championship on one assessment date: the query, the commands, and their busy
 * state and error. The workspace is cleared when the scope changes. A query keeps the shown error until it succeeds,
 * which clears it; a command clears it when it starts.
 */
export function useEquipmentRegistry(championshipId: string, asOfDate: string) {
  const { busy, error, setError, run } = useAsyncAction();
  const workspace = useScopedQuery(`${championshipId}:${asOfDate}`, {
    fetch: async () => {
      // A rejected request shows the rejection as text, `Error: …` for an error.
      const response = await equipmentRegistryService
        .getWorkspace({ championshipId, asOfDate })
        .catch((caught: unknown) => {
          throw new Error(String(caught));
        });
      return unwrap(response);
    },
    setError: (message) => {
      if (message !== null) setError(message);
    },
    onData: () => setError(null),
  });

  const execute = (
    request: () => ReturnType<typeof equipmentRegistryService.saveEquipment>,
    onSaved?: (saved: EquipmentRegistryWorkspace) => void,
  ) =>
    run(async () => {
      const saved = unwrap(await request());
      workspace.set(saved);
      onSaved?.(saved);
    });

  const commands: EquipmentRegistryCommands = {
    reload: () => execute(() => equipmentRegistryService.getWorkspace({ championshipId, asOfDate })),
    saveEquipment: (input, onSaved) => execute(() => equipmentRegistryService.saveEquipment(input), onSaved),
    recordCalibration: (input) => execute(() => equipmentRegistryService.recordCalibration(input)),
    recordInspection: (input) => execute(() => equipmentRegistryService.recordInspection(input)),
    withdraw: (input) => execute(() => equipmentRegistryService.withdraw(input)),
  };

  return { workspace: workspace.data, busy, error, commands };
}
