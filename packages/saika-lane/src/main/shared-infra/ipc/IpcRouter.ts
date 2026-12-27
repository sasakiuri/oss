// SPDX-License-Identifier: Apache-2.0
import type { Contract, InferHandlers, IpcErrorDto, ProcedureDef, ProcedureMap } from '@sasakiuri/saika-ipc';
import { validationIssues } from '@sasakiuri/saika-ipc';
import { failedResponse, IpcProcedureRegistry, toIpcError } from '@sasakiuri/saika-ipc/main';
import type { IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';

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
    this.registry.register(contract, handlers, ({ key, channel, proc, handler }) => {
      const isVoidInput = proc.input instanceof z.ZodVoid;
      return async (event, payload) => {
        if (!this.allows(event, channel, payload)) {
          return failedResponse(proc.kind, {
            code: 'IPC_FORBIDDEN',
            message: 'This window cannot perform this operation.',
          });
        }
        if (isVoidInput) return this.wrap(() => handler(event), key, proc);

        const parsed = proc.input.safeParse(payload);
        if (parsed.success) return this.wrap(() => handler(parsed.data, event), key, proc);

        const issues = validationIssues(parsed.error);
        const errors = issues.map(({ path, message }) => `${path}: ${message}`).join(', ');
        getLogger().warn(`Validation failed for "${channel}"`, 'main', { operation: key, errors });
        const response = failedResponse(proc.kind, {
          code: 'VALIDATION_ERROR',
          message: `[${key}] Invalid IPC payload: ${errors}`,
          metadata: { context: key, validationErrors: issues },
        });
        return this.validateOutput(response, key, proc);
      };
    });
  }

  private async wrap(invoke: () => Promise<unknown>, key: string, proc: ProcedureDef): Promise<unknown> {
    try {
      return this.validateOutput({ success: true, data: await invoke() }, key, proc);
    } catch (err) {
      const kind = proc.kind === 'query' ? 'Query' : 'Command';
      getLogger().error(`${kind} failed: ${key}`, 'main', { operation: key, error: errorMessage(err) });
      const error = toIpcError(err, { isDomainError, metadata: { operation: key } });
      return this.validateOutput(failedResponse(proc.kind, error), key, proc);
    }
  }

  /**
   * Lets a response reach the renderer only when it matches the contract. A response that does not is logged and
   * replaced by an IPC_INVALID_RESPONSE error; a valid one is sent as the handler built it.
   */
  private validateOutput(response: unknown, operationName: string, proc: ProcedureDef): unknown {
    const validated = proc.output.safeParse(response);
    if (validated.success) return response;

    const validationErrors = validationIssues(validated.error);
    getLogger().error(`Output validation failed: ${operationName}`, 'main', {
      operation: operationName,
      errors: validationErrors.map(({ path, message }) => `${path}: ${message}`).join(', '),
    });
    const invalid = ErrorCatalog.createError('IPC_INVALID_RESPONSE');
    const error: IpcErrorDto = {
      code: invalid.code,
      message: `[${operationName}] ${invalid.message}`,
      metadata: { context: operationName, validationErrors },
    };
    return failedResponse(proc.kind, error);
  }
}
