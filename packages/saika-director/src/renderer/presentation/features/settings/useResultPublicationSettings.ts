import { useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { resultPublicationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { ResultPublicationReviewSettingsDto } from '@/shared/ipc/contracts';

/**
 * Owns the official result checks of the installation: the draft, read when the panel mounts, whether the shown checks
 * were saved, which an edit clears, and the save command.
 */
export function useResultPublicationSettings() {
  const [settings, setSettings] = useState<ResultPublicationReviewSettingsDto | null>(null);
  const { busy, error, setError, run } = useAsyncAction();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let disposed = false;
    void resultPublicationService
      .getReviewSettings()
      .then((response) => {
        if (disposed) return;
        setSettings(unwrap(response));
      })
      .catch((caught: unknown) => {
        if (!disposed) setError(String(caught));
      });
    return () => {
      disposed = true;
    };
  }, []);
  const save = async () => {
    if (!settings) return;
    await run(async () => {
      setSaved(false);
      const response = await resultPublicationService.setReviewSettings(settings);
      setSettings(unwrap(response));
      setSaved(true);
    });
  };
  /** Replaces the draft with `next`; the checks are no longer reported as saved. */
  const edit = (next: ResultPublicationReviewSettingsDto) => {
    setSettings(next);
    setSaved(false);
  };
  return { settings, busy, error, saved, edit, save };
}
