// SPDX-License-Identifier: Apache-2.0
/** IPC contracts shared by main, preload and renderer. The only runtime dependency is Zod. */
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Common Zod schemas
// ---------------------------------------------------------------------------

export const IpcErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  stack: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type IpcErrorDto = z.infer<typeof IpcErrorSchema>;

/** Serializable field diagnostics shared by event, input and response validation. */
export function validationIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
}

export const CommandResponseSchema = z.object({
  success: z.boolean(),
  error: IpcErrorSchema.optional(),
});

export type CommandResponseDto = z.infer<typeof CommandResponseSchema>;

/**
 * Build a discriminated-union response schema for queries.
 *
 * Success: `{ success: true, data: T }`
 * Failure: `{ success: false, data: null, error: IpcErrorDto }`
 */
export function queryResponseSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.discriminatedUnion('success', [
    z.object({ success: z.literal(true), data: dataSchema }),
    z.object({ success: z.literal(false), data: z.null(), error: IpcErrorSchema }),
  ]);
}

/**
 * Build a discriminated-union response schema for commands that return data.
 *
 * Success: `{ success: true, data: T }`
 * Failure: `{ success: false, error: IpcErrorDto }`
 */
export function commandDataResponseSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.discriminatedUnion('success', [
    z.object({ success: z.literal(true), data: dataSchema }),
    z.object({ success: z.literal(false), error: IpcErrorSchema }),
  ]);
}

export {
  command,
  defineContract,
  defineEvent,
  defineEventContract,
  hasVoidInput,
  query,
  type Contract,
  type EventContract,
  type EventDef,
  type EventMap,
  type ProcedureDef,
  type ProcedureMap,
} from './contracts';

export type {
  InferBridge,
  InferBridges,
  InferEventBridge,
  InferEventPayload,
  InferHandlers,
  InferInput,
  InferOutput,
} from './bridgeTypes';
