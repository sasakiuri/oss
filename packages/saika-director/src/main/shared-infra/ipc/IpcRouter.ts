import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { Contract, ProcedureDef, ProcedureMap, InferHandlers } from '@sasakiuri/saika-ipc';
import { IpcProcedureRegistry, toIpcError } from '@sasakiuri/saika-ipc/main';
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
    this.registry.registerResponses(contract, handlers, {
      output: 'parsed',
      authorize: ({ key, channel, kind }, event, payload) => {
        try {
          return this.windowAccess(event, channel, kind, payload);
        } catch {
          logger.warn('Window access check failed', { operation: key });
          return false;
        }
      },
      invoke: ({ key, kind }, event, next) =>
        this.middleware
          ? this.middleware.invoke(
              { namespace: contract.namespace, operation: key, kind, senderId: event.sender.id },
              next,
            )
          : next(),
      invalidInput: ({ key, channel, issues, summary }) => {
        logger.warn(`Validation failed for "${channel}"`, { operation: key, issueCount: issues.length });
        return {
          code: ErrorCatalog.IPC.INVALID_PAYLOAD.code,
          message: `[${key}] ${ErrorCatalog.IPC.INVALID_PAYLOAD.message}: ${summary}`,
        };
      },
      invalidOutput: ({ key, issues }) => {
        logger.error('IPC response validation failed', { operation: key, issueCount: issues.length });
        return {
          code: ErrorCatalog.IPC.INVALID_RESPONSE.code,
          message: `[${key}] ${ErrorCatalog.IPC.INVALID_RESPONSE.message}`,
        };
      },
      failed: ({ key, kind }, error) => {
        logger.error(kind === 'query' ? 'Query failed' : 'Command failed', { operation: key });
        return toIpcError(error, { isDomainError, metadata: { operation: key } });
      },
    });
  }
}
