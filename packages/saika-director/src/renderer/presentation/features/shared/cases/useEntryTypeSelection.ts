import { useState, type Dispatch, type SetStateAction } from 'react';

/**
 * The entry type chosen in a case form, kept among the types the case currently allows.
 *
 * It starts at the first allowed type. When the allowed types no longer include the chosen one (for example after an
 * entry changed the case status), it resets to the first allowed type, or to `fallback` when none is allowed.
 * `resetLocalDraft` may only update state owned by the calling form, as it runs during render.
 */
export function useEntryTypeSelection<T extends string>(
  options: readonly T[],
  fallback: T,
  resetLocalDraft?: (next: T) => void,
): [T, Dispatch<SetStateAction<T>>] {
  const [entryType, setEntryType] = useState<T>(options[0] ?? fallback);

  // A select with a missing option already displays its first option. Reset the form
  // before committing that list so it cannot submit the previous authorization.
  const selected = options.includes(entryType) ? entryType : (options[0] ?? fallback);
  if (selected !== entryType) {
    setEntryType(selected);
    resetLocalDraft?.(selected);
  }
  return [selected, setEntryType];
}
