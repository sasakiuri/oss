import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { backupCaptureReadinessService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { BackupCaptureReadinessSettings } from '@/shared/ipc/contracts';

const noSources: readonly { eventId: string; label: string }[] = [];

/**
 * Owns the backup capture start checks of one competition: the stored settings and capture health, polled every two
 * seconds while no command runs (and at once on a new `refreshSignal`), the source choices, the draft (taken from the
 * first poll and kept by later ones) and the save command. A poll failure and a command error are kept apart.
 */
export function useBackupCaptureReadiness(competitionId: string, refreshSignal: number | undefined) {
  const [draft, setDraft] = useState<(BackupCaptureReadinessSettings & { expectedRevision: string }) | null>(null);
  const { busy, error, setError, run } = useAsyncAction();
  const [pollError, setPollError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const query = useScopedQuery(competitionId, {
    fetch: async () => {
      const [response, choices] = await Promise.all([
        backupCaptureReadinessService.get({ competitionId }),
        backupCaptureReadinessService.sources(),
      ]);
      return { readiness: unwrap(response), sources: unwrap(choices) };
    },
    setError: setPollError,
    clearsError: 'onSuccess',
    onData: ({ readiness }) =>
      setDraft((value) => value ?? { ...readiness.settings, expectedRevision: readiness.revision }),
    refreshSignal,
    poll: { intervalMs: 2000, paused: busy },
  });
  const current = query.data?.readiness ?? null;
  const sources = query.data?.sources ?? noSources;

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
      query.set((loaded) => loaded && { ...loaded, readiness: stored });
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
