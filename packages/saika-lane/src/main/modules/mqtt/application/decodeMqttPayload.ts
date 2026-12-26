// SPDX-License-Identifier: Apache-2.0
import type { z } from 'zod';

/** A received payload read as JSON and validated, or the step that failed; each receiver reports failures itself. */
export type DecodedMqttPayload<T> =
  | { readonly status: 'decoded'; readonly data: T }
  | { readonly status: 'invalid-json' }
  | { readonly status: 'invalid-payload'; readonly raw: unknown; readonly error: z.ZodError };

/** Reads one received MQTT payload as JSON and validates it with the receiver's schema. */
export function decodeMqttPayload<Schema extends z.ZodType>(
  payload: Buffer,
  schema: Schema,
): DecodedMqttPayload<z.output<Schema>> {
  let raw: unknown;
  try {
    raw = JSON.parse(payload.toString());
  } catch {
    return { status: 'invalid-json' };
  }
  const result = schema.safeParse(raw);
  return result.success
    ? { status: 'decoded', data: result.data }
    : { status: 'invalid-payload', raw, error: result.error };
}
