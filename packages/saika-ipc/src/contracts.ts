// SPDX-License-Identifier: Apache-2.0
// Channel definitions are shared by the main process, preload bridges and renderer contracts.
import { z } from 'zod';

/** A transform or refinement can throw even when called through Zod's safeParse. */
export function parseIpcValue(schema: z.ZodType, value: unknown) {
  try {
    return schema.safeParse(value);
  } catch {
    // Report a validation failure without forwarding the transform's exception or retrying it.
    const error = new z.ZodError([{ code: 'custom', path: [], message: 'IPC schema validation failed' }]);
    return { success: false, error } as const;
  }
}

export interface ProcedureDef<I extends z.ZodTypeAny = z.ZodTypeAny, O extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly kind: 'command' | 'query';
  readonly input: I;
  readonly output: O;
  readonly channelOverride?: string;
}

/** A void procedure omits the payload argument on both sides of the Electron bridge. */
export function hasVoidInput(procedure: ProcedureDef): boolean {
  return procedure.input instanceof z.ZodVoid;
}

interface ChannelOptions {
  /** Override the auto-generated channel name. */
  channel?: string;
}

function procedureBuilder(kind: ProcedureDef['kind']) {
  function procedure<I extends z.ZodTypeAny, O extends z.ZodTypeAny>(
    input: I,
    output: O,
    options?: ChannelOptions,
  ): ProcedureDef<I, O>;
  function procedure<O extends z.ZodTypeAny>(output: O, options?: ChannelOptions): ProcedureDef<z.ZodVoid, O>;
  function procedure(
    schema: z.ZodTypeAny,
    outputOrOptions?: z.ZodTypeAny | ChannelOptions,
    options?: ChannelOptions,
  ): ProcedureDef {
    if (outputOrOptions instanceof z.ZodType) {
      return { kind, input: schema, output: outputOrOptions, channelOverride: options?.channel };
    }
    return { kind, input: z.void(), output: schema, channelOverride: outputOrOptions?.channel };
  }
  return procedure;
}

/** Define a command. Omitting the input schema gives the command a void input. */
export const command = procedureBuilder('command');

/** Define a query. Omitting the input schema gives the query a void input. */
export const query = procedureBuilder('query');

export interface EventDef<T extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly kind: 'event';
  readonly schema: T;
  readonly channelOverride?: string;
}

export function defineEvent<T extends z.ZodTypeAny>(schema: T, options?: ChannelOptions): EventDef<T> {
  return { kind: 'event', schema, channelOverride: options?.channel };
}

/** A map of procedure names to ProcedureDef */
export type ProcedureMap = Record<string, ProcedureDef>;

/** Derive the channel map type from a procedure or event map */
type ChannelMap<D> = { readonly [K in keyof D]: string };

export interface Contract<NS extends string, P extends ProcedureMap> {
  readonly namespace: NS;
  readonly procedures: P;
  readonly channels: ChannelMap<P>;
}

export function defineContract<NS extends string, P extends ProcedureMap>(
  namespace: NS,
  procedures: P,
): Contract<NS, P> {
  return { namespace, procedures, channels: channelsFor(namespace, procedures) };
}

/** Each definition uses its channel override, or `namespace:key`. */
function channelsFor<D extends Record<string, { readonly channelOverride?: string }>>(
  namespace: string,
  definitions: D,
): ChannelMap<D> {
  return Object.fromEntries(
    Object.entries(definitions).map(([key, definition]) => [key, definition.channelOverride ?? `${namespace}:${key}`]),
  ) as ChannelMap<D>;
}

export type EventMap = Record<string, EventDef>;

export interface EventContract<NS extends string, E extends EventMap> {
  readonly namespace: NS;
  readonly events: E;
  readonly channels: ChannelMap<E>;
}

export function defineEventContract<NS extends string, E extends EventMap>(
  namespace: NS,
  events: E,
): EventContract<NS, E> {
  return { namespace, events, channels: channelsFor(namespace, events) };
}
