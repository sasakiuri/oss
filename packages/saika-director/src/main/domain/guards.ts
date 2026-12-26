// SPDX-License-Identifier: Apache-2.0

/** Returns the trimmed text, or throws `<name> is required` when nothing remains. */
export function requiredText(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${name} is required`);
  return normalized;
}

/** Returns the trimmed text, or null when it is missing or blank. */
export function optionalText(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

/** Returns a copy of the date, or throws `<name> must be valid` for an invalid date. */
export function validDate(value: Date, name: string): Date {
  if (!Number.isFinite(value.getTime())) throw new Error(`${name} must be valid`);
  return new Date(value.getTime());
}

/** Returns the value, or throws `<name> must be a SHA-256 digest` unless it is 64 lowercase hexadecimal characters. */
export function sha256Digest(value: string, name: string): string {
  if (!/^[a-f0-9]{64}$/.test(value)) throw new Error(`${name} must be a SHA-256 digest`);
  return value;
}

/** Returns the value, or throws `<name> must be a positive integer`. */
export function positiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
}

/** Returns the value, or throws `<name> must be a non-negative integer`. */
export function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

/** Returns null for a missing value, else the value checked like `positiveInteger`. */
export function optionalPositiveInteger(value: number | null | undefined, name: string): number | null {
  return value === undefined || value === null ? null : positiveInteger(value, name);
}

/** Returns null for a missing value, else the value checked like `nonNegativeInteger`. */
export function optionalNonNegativeInteger(value: number | null | undefined, name: string): number | null {
  return value === undefined || value === null ? null : nonNegativeInteger(value, name);
}
