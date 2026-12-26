// SPDX-License-Identifier: Apache-2.0
import { useCallback, useRef, useState } from 'react';

/** A refresh must not replace local edits. A save can clear only the edits it submitted. */
export function useEditorSaveState() {
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const revision = useRef(0);
  const dirty = useRef(false);

  const markDirty = useCallback(() => {
    revision.current++;
    dirty.current = true;
    setIsDirty(true);
  }, []);

  /** Restore a clean draft and invalidate any older save still in flight. */
  const discard = useCallback(() => {
    revision.current++;
    dirty.current = false;
    setIsDirty(false);
  }, []);

  const refresh = useCallback((load: () => void) => {
    if (dirty.current) return;
    load();
    revision.current++;
  }, []);

  const save = useCallback(
    async <T>(submit: () => Promise<T>, apply?: (result: NonNullable<T>, current: boolean) => void) => {
      const submitted = revision.current;
      setIsSaving(true);
      try {
        const result = await submit();
        if (!result) return;
        const current = submitted === revision.current;
        apply?.(result, current);
        if (current) {
          dirty.current = false;
          setIsDirty(false);
        }
      } finally {
        setIsSaving(false);
      }
    },
    [],
  );

  return { isDirty, isSaving, markDirty, discard, refresh, save };
}
