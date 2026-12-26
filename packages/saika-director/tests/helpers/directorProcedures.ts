// SPDX-License-Identifier: Apache-2.0
import { directorBridgeContracts } from '@/shared/ipc/directorBridgeContracts';

/** Every procedure the renderer can call through the preload bridge. */
export function directorProcedures() {
  return Object.entries(directorBridgeContracts).flatMap(([bridge, contract]) =>
    Object.entries(contract.procedures).map(([operation, procedure]) => ({
      bridge,
      namespace: contract.namespace,
      operation,
      kind: procedure.kind,
      channel: (contract.channels as Record<string, string>)[operation]!,
    })),
  );
}
