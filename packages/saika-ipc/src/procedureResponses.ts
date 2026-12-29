// SPDX-License-Identifier: Apache-2.0
import type { IpcMainInvokeEvent } from 'electron';

import { hasVoidInput, parseIpcValue, type ProcedureDef } from './contracts';
import { validationIssues, type IpcErrorDto } from './responseSchemas';

export interface ProcedureBinding {
  key: string;
  channel: string;
  proc: ProcedureDef;
  handler: (...args: unknown[]) => Promise<unknown>;
}

export type Listener = (event: IpcMainInvokeEvent, payload: unknown) => Promise<unknown>;

interface Operation {
  readonly key: string;
  readonly channel: string;
  readonly kind: ProcedureDef['kind'];
}

type Issues = ReturnType<typeof validationIssues>;
interface ValidationProblem extends Operation {
  readonly issues: Issues;
  readonly summary: string;
}
type ValidationError = Pick<IpcErrorDto, 'code' | 'message'>;

/** Applications choose their response representation, diagnostics and invocation middleware. */
export interface ProcedureResponsePolicy<Payload extends 'parsed' | 'received'> {
  readonly output: Payload;
  /** Check the caller and raw payload. An allowed read can restrict which part of its result the caller sees. */
  authorize(operation: Operation, event: IpcMainInvokeEvent, payload: unknown): boolean | ((data: unknown) => unknown);
  invalidInput(problem: ValidationProblem): ValidationError;
  invalidOutput(problem: ValidationProblem): ValidationError;
  failed(operation: Operation, error: unknown): IpcErrorDto;
  invoke?(operation: Operation, event: IpcMainInvokeEvent, next: () => Promise<unknown>): Promise<unknown>;
}

/** Failed queries have an explicit null result, while failed commands omit data. */
export function failedResponse(kind: ProcedureDef['kind'], error: IpcErrorDto) {
  return kind === 'query' ? ({ success: false, data: null, error } as const) : ({ success: false, error } as const);
}

export function responseListener(
  { key, channel, proc, handler }: ProcedureBinding,
  policy: ProcedureResponsePolicy<'parsed' | 'received'>,
): Listener {
  const operation = { key, channel, kind: proc.kind };
  const voidInput = hasVoidInput(proc);

  function invalid(reason: 'invalidInput' | 'invalidOutput', issues: Issues) {
    const summary = issues.map(({ path, message }) => `${path}: ${message}`).join(', ');
    const { code, message } = policy[reason]({ ...operation, issues, summary });
    return failedResponse(proc.kind, { code, message, metadata: { context: key, validationErrors: issues } });
  }

  function checked(response: unknown) {
    const parsed = parseIpcValue(proc.output, response);
    // A broken output contract can reject its own error envelope. Return that failure once.
    if (!parsed.success) return invalid('invalidOutput', validationIssues(parsed.error));
    return policy.output === 'parsed' ? parsed.data : response;
  }

  return async (event, payload) => {
    // A window can close while the policy reads its context. Only an explicit grant
    // or a result projection authorizes the operation, including commands without input.
    let access: ReturnType<typeof policy.authorize>;
    try {
      access = policy.authorize(operation, event, payload);
    } catch {
      access = false;
    }
    if (access !== true && typeof access !== 'function') {
      return failedResponse(proc.kind, {
        code: 'IPC_FORBIDDEN',
        message: 'This window cannot perform this operation.',
      });
    }

    let next: () => Promise<unknown>;
    if (voidInput) next = () => handler(event);
    else {
      const input = parseIpcValue(proc.input, payload);
      if (!input.success) return checked(invalid('invalidInput', validationIssues(input.error)));
      next = () => handler(input.data, event);
    }

    try {
      const data = await (policy.invoke ? policy.invoke(operation, event, next) : next());
      return checked({ success: true, data: access === true ? data : await access(data) });
    } catch (error) {
      return checked(failedResponse(proc.kind, policy.failed(operation, error)));
    }
  };
}
