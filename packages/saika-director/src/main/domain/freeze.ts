// SPDX-License-Identifier: Apache-2.0

/** Freezes the value and every object it contains; returns the value. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) deepFreeze(nested);
  }
  return value;
}

/** A copy of a JSON value, as it would be stored and read back. */
export function jsonCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The event with a JSON copy of its payload, so the caller's payload object is not shared. */
export function withCopiedPayload<E extends { readonly payload: unknown }>(event: E): E {
  return { ...event, payload: jsonCopy(event.payload) };
}
