import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

/**
 * The entry type chosen in a case form, kept among the types the case currently allows.
 *
 * It starts at the first allowed type. When the allowed types no longer include the chosen one (for example after an
 * entry changed the case status), it resets to the first allowed type, or to `fallback` when none is allowed.
 */
export function useEntryTypeSelection<T extends string>(
  options: readonly T[],
  fallback: T,
  onInvalidated?: (next: T) => void,
): [T, Dispatch<SetStateAction<T>>] {
  const [entryType, setEntryType] = useState<T>(options[0] ?? fallback);

  useEffect(() => {
    if (options.includes(entryType)) return;
    const next = options[0] ?? fallback;
    if (next === entryType) return;
    setEntryType(next);
    onInvalidated?.(next);
  }, [entryType, fallback, options, onInvalidated]);

  return [entryType, setEntryType];
}
