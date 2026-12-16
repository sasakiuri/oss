import { useEffect, useRef, useState } from 'react';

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
  const [status, setStatus] = useState<EstBackupCaptureStatusDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastSource = useRef<string | null>(null);
  const mounted = useRef(true);
  const currentEventId = useRef(eventId);
  currentEventId.current = eventId;
  useEffect(() => {
    setStatus(null);
    setBusy(false);
    setError(null);
    lastSource.current = null;
  }, [eventId]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const result = await estBackupVerificationService.getCapture({ eventId });
        if (cancelled) return;
        setStatus(unwrap(result));
        setError(null);
      } catch (caught) {
        if (!cancelled) setError(String(caught));
      } finally {
        if (!cancelled) timer = setTimeout(() => void refresh(), 2000);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [eventId, busy]);

  useEffect(() => {
    if (status?.sourceId && lastSource.current !== status.sourceId) {
      lastSource.current = status.sourceId;
      onCaptured();
    }
  }, [status?.sourceId, onCaptured]);

  const act = async (work: () => Promise<CaptureResponse>) => {
    const operationEventId = eventId;
    const current = () => mounted.current && currentEventId.current === operationEventId;
    setBusy(true);
    setError(null);
    try {
      const captured = unwrap(await work());
      if (current()) setStatus(captured);
    } catch (caught) {
      if (current()) setError(String(caught));
    } finally {
      if (current()) setBusy(false);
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
