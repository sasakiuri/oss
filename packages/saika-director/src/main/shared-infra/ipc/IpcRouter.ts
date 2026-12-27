import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { z } from 'zod';
import type { Contract, ProcedureDef, ProcedureMap, InferHandlers, IpcErrorDto } from '@sasakiuri/saika-ipc';
import { validationIssues } from '@sasakiuri/saika-ipc';
import { failedResponse, IpcProcedureRegistry, toIpcError } from '@sasakiuri/saika-ipc/main';
import { ErrorCatalog } from '@/shared/errors/ErrorCatalog';
import { Logger } from '@/shared/logging';
import { DomainError } from '@/shared/errors/DomainError';
import type { IpcInvocationMiddleware } from './IpcInvocationMiddleware';

const logger = Logger.create('IpcRouter');

const isDomainError = (error: unknown): error is DomainError => error instanceof DomainError;

/** The Electron invocation a handler receives as its last argument. */
export function ipcInvokeEvent(event: unknown): IpcMainInvokeEvent {
  return event as IpcMainInvokeEvent;
}

/** Finds the window an invocation came from. */
export interface SenderWindowLookup {
  findWindowIdByWebContents(webContents: WebContents): string | null;
}

/** A permitted read can be limited to a projection before output validation. */
export type IpcWindowAccess = (
  event: IpcMainInvokeEvent,
  channel: string,
  kind: ProcedureDef['kind'],
  payload: unknown,
) => boolean | ((data: unknown) => unknown);

/** The sender of an invocation from the main window's top frame; any other window or frame is refused with `message`. */
export function mainWindowSender(windows: SenderWindowLookup, event: unknown, message: string): WebContents {
  const { sender, senderFrame } = ipcInvokeEvent(event);
  if (windows.findWindowIdByWebContents(sender) !== 'main' || senderFrame !== sender.mainFrame)
    throw new Error(message);
  return sender;
}

/**
 * Registers contract handlers with input/output validation and error responses.
 * Duplicate channels are rejected.
 */
export class IpcRouter {
  private readonly registry = new IpcProcedureRegistry({
    missingHandler: (namespace, key) =>
      new Error(`IpcRouter: missing handler for procedure "${key}" in contract "${namespace}"`),
    duplicateChannel: (channel) => {
      logger.error(`Duplicate channel registration: "${channel}"`);
      return new Error(`IpcRouter: duplicate channel registration: "${channel}"`);
    },
  });

  constructor(
    private readonly windowAccess: IpcWindowAccess,
    private readonly middleware?: IpcInvocationMiddleware,
  ) {}

  /**
   * Register all procedures from a contract with their handlers.
   */
  register<C extends Contract<string, ProcedureMap>>(contract: C, handlers: InferHandlers<C>): void {
    this.registry.register(contract, handlers, ({ key, channel, proc, handler }) => {
      const isVoidInput = proc.input instanceof z.ZodVoid;

      return async (event, payload) => {
        let access: ReturnType<IpcWindowAccess> = false;
        try {
          access = this.windowAccess(event, channel, proc.kind, payload);
        } catch {
          logger.warn('Window access check failed', { operation: key });
        }
        if (!access) {
          return failedResponse(proc.kind, {
            code: 'IPC_FORBIDDEN',
            message: 'This window cannot perform this operation.',
          });
        }
        const invoke = async (next: () => Promise<unknown>) => {
          const data = this.middleware
            ? await this.middleware.invoke(
                { namespace: contract.namespace, operation: key, kind: proc.kind, senderId: event.sender.id },
                next,
              )
            : await next();
          return access === true ? data : access(data);
        };
        if (!isVoidInput) {
          const parseResult = proc.input.safeParse(payload);
          if (!parseResult.success) {
            const issues = validationIssues(parseResult.error);
            const zodErrors = issues.map(({ path, message }) => `${path}: ${message}`).join(', ');
            const errorMessage = `[${key}] ${ErrorCatalog.IPC.INVALID_PAYLOAD.message}: ${zodErrors}`;

            logger.warn(`Validation failed for "${channel}"`, {
              operation: key,
              issueCount: issues.length,
            });

            const validationError: IpcErrorDto = {
              code: ErrorCatalog.IPC.INVALID_PAYLOAD.code,
              message: errorMessage,
              metadata: {
                context: key,
                validationErrors: issues,
              },
            };

            return this.validateOutput(failedResponse(proc.kind, validationError), key, proc);
          }

          return this.wrap(() => invoke(() => handler(parseResult.data, event)), key, proc);
        }

        return this.wrap(() => invoke(() => handler(event)), key, proc);
      };
    });
  }

  /**
   * Wrap a handler's result in the response format of its kind:
   * success → { success: true, data: result }
   * failure → { success: false, error } for a command, { success: false, data: null, error } for a query
   */
  private async wrap(fn: () => Promise<unknown>, operationName: string, proc: ProcedureDef): Promise<unknown> {
    try {
      const result = await fn();
      return this.validateOutput({ success: true, data: result }, operationName, proc);
    } catch (err) {
      logger.error(proc.kind === 'query' ? 'Query failed' : 'Command failed', { operation: operationName });
      return this.validateOutput(
        failedResponse(proc.kind, toIpcError(err, { isDomainError, metadata: { operation: operationName } })),
        operationName,
        proc,
      );
    }
  }

  private validateOutput(response: unknown, operationName: string, proc: ProcedureDef): unknown {
    const parseResult = proc.output.safeParse(response);
    if (parseResult.success) return parseResult.data;

    const validationErrors = validationIssues(parseResult.error);
    logger.error('IPC response validation failed', {
      operation: operationName,
      issueCount: validationErrors.length,
    });
    const error: IpcErrorDto = {
      code: ErrorCatalog.IPC.INVALID_RESPONSE.code,
      message: `[${operationName}] ${ErrorCatalog.IPC.INVALID_RESPONSE.message}`,
      metadata: {
        context: operationName,
        validationErrors,
      },
    };
    return failedResponse(proc.kind, error);
  }
}
