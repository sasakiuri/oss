// SPDX-License-Identifier: Apache-2.0

/**
 * The active entries of an append-only history: the entries `isActive` accepts that no entry of the history
 * reverses. `reverses` returns the id of the entry an entry reverses, or null when it reverses none.
 */
export function withoutReversed<T extends { readonly id: string }>(
  history: readonly T[],
  { reverses, isActive }: { reverses(entry: T): string | null; isActive(entry: T): boolean },
): T[] {
  const reversed = new Set(
    history.flatMap((entry) => {
      const id = reverses(entry);
      return id === null ? [] : [id];
    }),
  );
  return history.filter((entry) => isActive(entry) && !reversed.has(entry.id));
}
