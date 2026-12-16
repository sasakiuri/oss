import { useEffect, useRef, useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { estBackupVerificationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { EstBackupCaptureStatusDto } from '@/shared/ipc/contracts';

type CaptureResponse = Awaited<ReturnType<typeof estBackupVerificationService.startCapture>>;
type StartCaptureInput = Parameters<typeof estBackupVerificationService.startCapture>[0];

/**
 * Owns the continuous backup capture of one event: the capture status, polled every two seconds while no command runs,
 * and the commands that start, resume, forget, check and stop the capture. A new event clears the status, the busy
 * state and the error; a command of an earlier event or of an unmounted panel changes nothing. `onCaptured` runs when
 * the status names another captured source.
 */
export function useEstBackupCapture(eventId: string, onCaptured: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastSource = useRef<string | null>(null);
  // A failed read shows as text, `Error: …`, until a poll succeeds.
  const query = useScopedQuery<EstBackupCaptureStatusDto>(eventId, {
    fetch: async () => unwrap(await estBackupVerificationService.getCapture({ eventId })),
    setError,
    describeFailure: String,
    poll: { intervalMs: 2000, paused: busy },
  });
  const status = query.data;
  useEffect(() => {
    setBusy(false);
    lastSource.current = null;
  }, [eventId]);

  useEffect(() => {
    if (status?.sourceId && lastSource.current !== status.sourceId) {
      lastSource.current = status.sourceId;
      onCaptured();
    }
  }, [status?.sourceId, onCaptured]);

  const act = async (work: () => Promise<CaptureResponse>) => {
    const { visit } = query;
    setBusy(true);
    setError(null);
    try {
      const captured = unwrap(await work());
      if (visit.active) query.setNewest(captured);
    } catch (caught) {
      if (visit.active) setError(String(caught));
    } finally {
      if (visit.active) setBusy(false);
    }
  };

  const commands = {
    /** Asks for a source and starts capturing it with the given settings. */
    start: (settings: Omit<StartCaptureInput, 'eventId'>) =>
      act(() => estBackupVerificationService.startCapture({ eventId, ...settings })),
    resume: () => act(() => estBackupVerificationService.resumeCapture({ eventId })),
    forget: () => act(() => estBackupVerificationService.forgetCapture({ eventId })),
    check: (runId: string) => act(() => estBackupVerificationService.checkCapture({ eventId, runId })),
    stop: (runId: string) => act(() => estBackupVerificationService.stopCapture({ eventId, runId })),
  };

  return { status, busy, error, commands };
}
