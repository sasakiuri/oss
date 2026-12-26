// SPDX-License-Identifier: Apache-2.0
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { mqttContract } from '@/shared/ipc/contracts';

type MqttHandlers = LaneHandlers<typeof mqttContract>;
type MqttProcedure = keyof MqttHandlers;
type ProcedureInput<P extends MqttProcedure> = Parameters<MqttHandlers[P]>[0];
type ProcedureResult<P extends MqttProcedure> = Awaited<ReturnType<MqttHandlers[P]>>;

/** A Lane-owned signal as the renderer reads, declares and clears it. */
export interface LaneSignalIpc<
  Get extends MqttProcedure,
  Declare extends MqttProcedure,
  Clear extends MqttProcedure,
  State,
  Declaration,
> {
  readonly procedures: { readonly get: Get; readonly declare: Declare; readonly clear: Clear };
  readonly service: {
    getState(): State | null;
    declare(declaration: Declaration): State;
    clear(clearance: ProcedureInput<Clear> & { readonly clearedBy: string }): State;
  };
  /** Builds the declaration; trusted Lane context is captured here, before the service declares. */
  readonly declaration: (input: ProcedureInput<Declare>) => Declaration | Promise<Declaration>;
  readonly publisher: { publishCurrentState(): Promise<void> };
  /** The signal as all three procedures return it. */
  readonly payload: (
    laneId: string,
    state: State | null,
  ) => ProcedureResult<Get> & ProcedureResult<Declare> & ProcedureResult<Clear>;
  /** Warnings logged when the retained publication after a declaration or a clearance fails. */
  readonly retainedLocally: { readonly declared: string; readonly cleared: string };
}

/**
 * Serves one Lane-owned signal over IPC. Each declaration and clearance is published retained; when that
 * publication fails, the signal stays recorded locally and the reconnect republish sends it.
 */
export function laneSignalIpcHandlers<
  Get extends MqttProcedure,
  Declare extends MqttProcedure,
  Clear extends MqttProcedure,
  State,
  Declaration,
>(
  signal: LaneSignalIpc<Get, Declare, Clear, State, Declaration>,
  laneIdentity: Pick<LaneIdentity, 'laneId'>,
): Pick<MqttHandlers, Get | Declare | Clear> {
  const { procedures, service, publisher, payload, retainedLocally } = signal;
  const handlers = {
    [procedures.get]: async () => payload(laneIdentity.laneId(), service.getState()),
    [procedures.declare]: async (input: ProcedureInput<Declare>) => {
      const state = service.declare(await signal.declaration(input));
      await publishRetainedOrWarn(publisher, retainedLocally.declared);
      return payload(laneIdentity.laneId(), state);
    },
    [procedures.clear]: async (input: ProcedureInput<Clear> & object) => {
      const state = service.clear({ ...input, clearedBy: 'Lane user' });
      await publishRetainedOrWarn(publisher, retainedLocally.cleared);
      return payload(laneIdentity.laneId(), state);
    },
  };
  // Computed keys lose their literal types; the signal's types tie each handler to its procedure.
  return handlers as Pick<MqttHandlers, Get | Declare | Clear>;
}

function publishRetainedOrWarn(publisher: { publishCurrentState(): Promise<void> }, message: string): Promise<void> {
  return publisher.publishCurrentState().catch((error: unknown) => {
    getLogger().warn(message, 'mqtt', { error: errorMessage(error) });
  });
}
