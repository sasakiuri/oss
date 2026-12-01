// SPDX-License-Identifier: MIT
import type { Contract, InferHandlers, IpcErrorDto, ProcedureDef, ProcedureMap } from '@sasakiuri/saika-ipc';
import { validationIssues } from '@sasakiuri/saika-ipc';
import { failedResponse, toIpcError } from '@sasakiuri/saika-ipc/main';
import { ipcMain } from 'electron';
import { z } from 'zod';

import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { ErrorCatalog } from '@/shared/errors/ErrorCatalog';
import { errorMessage } from '@/shared/errors/errorMessage';
import { isDomainError } from '@/shared/errors/isDomainError';

/** Registers IPC handlers with Zod validation, response wrapping, and duplicate-channel checks. */
export class IpcRouter {
  private readonly registeredChannels = new Set<string>();

  /**
   * Register all procedures from a contract with their handlers.
   */
  register<C extends Contract<string, ProcedureMap>>(contract: C, handlers: InferHandlers<C>): void {
    for (const key of Object.keys(contract.procedures)) {
      const channel = contract.channels[key]!;
      const proc = contract.procedures[key]!;
      const handler = handlers[key as keyof typeof handlers] as (...args: unknown[]) => Promise<unknown>;

      // Fail-fast: handler must exist for every procedure in the contract
      if (!handler) {
        throw ErrorCatalog.createError('IPC_HANDLER_MISSING', {
          detail: `Missing handler for procedure "${key}" in contract "${contract.namespace}"`,
        });
      }

      // Duplicate channel detection
      if (this.registeredChannels.has(channel)) {
        const logger = getLogger();
        logger.error(`Duplicate channel registration: "${channel}"`);
        throw ErrorCatalog.createError('IPC_DUPLICATE_CHANNEL', {
          detail: `Duplicate channel registration: "${channel}"`,
        });
      }
      this.registeredChannels.add(channel);

      const isVoidInput = proc.input instanceof z.ZodVoid;
      ipcMain.handle(channel, async (event, payload) => {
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
      });
    }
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
