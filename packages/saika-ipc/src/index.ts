// SPDX-License-Identifier: Apache-2.0
/** IPC contracts shared by main, preload and renderer. The only runtime dependency is Zod. */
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

export {
  CommandResponseSchema,
  IpcErrorSchema,
  commandDataResponseSchema,
  queryResponseSchema,
  validationIssues,
  type CommandResponseDto,
  type IpcErrorDto,
} from './responseSchemas';
