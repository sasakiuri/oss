// SPDX-License-Identifier: Apache-2.0
/**
 * JSON with object keys ordered by `localeCompare`. The competition evidence bundle format and the revisions of
 * stored observation reviews were produced with this ordering, so it stays for them. Other comparisons and digests
 * use the locale-independent `canonicalJson` from `@sasakiuri/saika-rules`.
 */
export function localeOrderedJson(value: unknown): string {
  return JSON.stringify(localeOrder(value));
}

function localeOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(localeOrder);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, localeOrder(item)]),
    );
  }
  return value;
}
