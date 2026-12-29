// SPDX-License-Identifier: Apache-2.0
import type { z } from 'zod';

import type { Contract, EventContract, EventDef, EventMap, ProcedureDef, ProcedureMap } from './contracts';

/** Infer the parsed input type of a procedure */
export type InferInput<P> = P extends ProcedureDef<infer I, z.ZodTypeAny> ? z.infer<I> : never;

/** Infer the parsed output type of a procedure */
export type InferOutput<P> = P extends ProcedureDef<z.ZodTypeAny, infer O> ? z.infer<O> : never;

/** Infer the parsed payload type of an event */
export type InferEventPayload<E> = E extends EventDef<infer T> ? z.infer<T> : never;

/**
 * Generate the client-side (renderer -> preload) bridge API type.
 *
 * - Procedures with `z.void()` input produce `() => Promise<Output>`
 * - Procedures with input accept the payload before the main process parses it.
 */
export type InferBridge<C extends Contract<string, ProcedureMap>> = {
  [K in keyof C['procedures']]: C['procedures'][K]['input'] extends z.ZodVoid
    ? () => Promise<InferOutput<C['procedures'][K]>>
    : (input: z.input<C['procedures'][K]['input']>) => Promise<InferOutput<C['procedures'][K]>>;
};

/** Procedure namespaces exposed on an application's preload API. */
export type InferBridges<M extends Record<string, Contract<string, ProcedureMap>>> = {
  -readonly [N in keyof M]: InferBridge<M[N]>;
};

/**
 * Generate the event subscription bridge type for the renderer.
 *
 * Each event becomes `(callback: (data: Payload) => void) => () => void`
 * (subscribe returns an unsubscribe function).
 */
export type InferEventBridge<
  C extends EventContract<string, EventMap>,
  Payload extends 'received' | 'parsed' = 'parsed',
> = {
  [K in keyof C['events']]: (
    callback: (
      data: Payload extends 'received' ? z.input<C['events'][K]['schema']> : InferEventPayload<C['events'][K]>,
    ) => void,
  ) => () => void;
};

/** The router only validates and forwards a handler result, so readonly domain values are accepted. */
type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

/** Commands without success data place no restriction on the handler's return value. */
type SuccessData<Response, Success = Extract<Response, { success: true }>> = [Success] extends [never]
  ? unknown
  : 'data' extends keyof Success
    ? DeepReadonly<Success['data']>
    : unknown;

type InferHandlerResult<P, Payload> =
  P extends ProcedureDef<z.ZodTypeAny, infer O>
    ? SuccessData<z.input<O>> & (Payload extends 'received' ? SuccessData<z.output<O>> : unknown)
    : never;

/**
 * Handlers return domain values. The router wraps them in command or query responses.
 * Routers that forward the received response unchanged need the data to satisfy both
 * the schema input and the renderer's output type, including fields with defaults.
 * A z.void() input produces a handler with no payload argument.
 */
export type InferHandlers<
  C extends Contract<string, ProcedureMap>,
  Payload extends 'received' | 'parsed' = 'parsed',
> = {
  [K in keyof C['procedures']]: C['procedures'][K]['input'] extends z.ZodVoid
    ? (event?: unknown) => Promise<InferHandlerResult<C['procedures'][K], Payload>>
    : (
        input: InferInput<C['procedures'][K]>,
        event?: unknown,
      ) => Promise<InferHandlerResult<C['procedures'][K], Payload>>;
};
