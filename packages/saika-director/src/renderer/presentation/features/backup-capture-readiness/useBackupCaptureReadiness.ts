import { useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { backupCaptureReadinessService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { BackupCaptureReadinessDto, BackupCaptureReadinessSettings } from '@/shared/ipc/contracts';

/**
 * Owns the backup capture start checks of one competition: the stored settings and capture health, polled every two
 * seconds while no command runs (and at once on a new `refreshSignal`), the source choices, the draft (taken from the
 * first poll and kept by later ones) and the save command. A poll failure and a command error are kept apart.
 */
export function useBackupCaptureReadiness(competitionId: string, refreshSignal: number | undefined) {
  const [current, setCurrent] = useState<BackupCaptureReadinessDto | null>(null);
  const [draft, setDraft] = useState<(BackupCaptureReadinessSettings & { expectedRevision: string }) | null>(null);
  const [sources, setSources] = useState<{ eventId: string; label: string }[]>([]);
  const { busy, error, setError, run } = useAsyncAction();
  const [pollError, setPollError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const [response, choices] = await Promise.all([
          backupCaptureReadinessService.get({ competitionId }),
          backupCaptureReadinessService.sources(),
        ]);
        if (cancelled) return;
        const readiness = unwrap(response);
        const sourceChoices = unwrap(choices);
        setCurrent(readiness);
        setPollError(null);
        setSources(sourceChoices);
        setDraft((value) => value ?? { ...readiness.settings, expectedRevision: readiness.revision });
      } catch (caught) {
        if (!cancelled) setPollError(errorMessage(caught));
      } finally {
        if (!cancelled) timer = setTimeout(() => void refresh(), 2000);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [competitionId, busy, refreshSignal]);

  const update = (patch: Partial<BackupCaptureReadinessSettings>) => {
    setDraft((value) => (value ? { ...value, ...patch } : null));
    setSaved(false);
  };
  const save = async () => {
    if (!draft) return;
    await run(async () => {
      setSaved(false);
      const response = await backupCaptureReadinessService.save(draft);
      const stored = unwrap(response);
      setCurrent(stored);
      setDraft({ ...stored.settings, expectedRevision: stored.revision });
      setSaved(true);
    });
  };
  /** Puts the stored settings back into the draft and clears the command error. */
  const reloadSaved = () => {
    if (current) setDraft({ ...current.settings, expectedRevision: current.revision });
    setSaved(false);
    setError(null);
  };

  return { current, draft, sources, busy, error, pollError, saved, commands: { update, save, reloadSaved } };
}
