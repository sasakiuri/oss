// SPDX-License-Identifier: Apache-2.0
import type { Contract, InferHandlers, ProcedureMap } from '@sasakiuri/saika-ipc';
import { IpcProcedureRegistry, toIpcError } from '@sasakiuri/saika-ipc/main';
import type { IpcMainInvokeEvent } from 'electron';

import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { isDomainError } from '@/main/shared-infra/errors/isDomainError';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

export type LaneHandlers<C extends Contract<string, ProcedureMap>> = InferHandlers<C, 'received'>;
export type LaneIpcAccess = (event: IpcMainInvokeEvent, channel: string, payload: unknown) => boolean;

/** Registers IPC handlers with Zod validation, response wrapping, and duplicate-channel checks. */
export class IpcRouter {
  constructor(private readonly allows: LaneIpcAccess) {}

  private readonly registry = new IpcProcedureRegistry<'received'>({
    missingHandler: (namespace, key) =>
      ErrorCatalog.createError('IPC_HANDLER_MISSING', {
        detail: `Missing handler for procedure "${key}" in contract "${namespace}"`,
      }),
    duplicateChannel: (channel) => {
      const detail = `Duplicate channel registration: "${channel}"`;
      getLogger().error(detail);
      return ErrorCatalog.createError('IPC_DUPLICATE_CHANNEL', { detail });
    },
  });

  /**
   * Register all procedures from a contract with their handlers.
   */
  register<C extends Contract<string, ProcedureMap>>(contract: C, handlers: LaneHandlers<C>): void {
    this.registry.registerResponses(contract, handlers, {
      output: 'received',
      authorize: ({ channel }, event, payload) => this.allows(event, channel, payload),
      invalidInput: ({ key, channel, summary }) => {
        getLogger().warn(`Validation failed for "${channel}"`, 'main', { operation: key, errors: summary });
        return { code: 'VALIDATION_ERROR', message: `[${key}] Invalid IPC payload: ${summary}` };
      },
      invalidOutput: ({ key, summary }) => {
        getLogger().error(`Output validation failed: ${key}`, 'main', { operation: key, errors: summary });
        const invalid = ErrorCatalog.createError('IPC_INVALID_RESPONSE');
        return { code: invalid.code, message: `[${key}] ${invalid.message}` };
      },
      failed: ({ key, kind }, error) => {
        const label = kind === 'query' ? 'Query' : 'Command';
        getLogger().error(`${label} failed: ${key}`, 'main', { operation: key, error: errorMessage(error) });
        return toIpcError(error, { isDomainError, metadata: { operation: key } });
      },
    });
  }
}
