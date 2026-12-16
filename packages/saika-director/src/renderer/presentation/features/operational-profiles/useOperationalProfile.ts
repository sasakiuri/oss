import { useEffect, useRef, useState } from 'react';

import { operationalProfilesService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type {
  OperationalProfileMode,
  OperationalProfilePreviewDto,
  OperationalProfileResultDto,
} from '@/shared/ipc/contracts';

/**
 * Owns the operational profile draft of one competition: the proposed modes, their preview (read again whenever the
 * modes change and after an apply), the result of the last apply and the apply command. Choosing modes clears the
 * preview, the result and the error. Nothing changes once the editor unmounted. `onApplied` runs after a successful
 * apply.
 */
export function useOperationalProfile(competitionId: string, onApplied: () => void) {
  const [modes, setModes] = useState<Record<string, OperationalProfileMode>>({});
  const [preview, setPreview] = useState<OperationalProfilePreviewDto | null>(null);
  const [result, setResult] = useState<OperationalProfileResultDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    setPreview(null);
    void operationalProfilesService
      .preview({ competitionId, modes })
      .then((response) => {
        if (disposed) return;
        setPreview(unwrap(response));
      })
      .catch((caught: unknown) => {
        if (!disposed) setError(String(caught));
      });
    return () => {
      disposed = true;
    };
  }, [competitionId, modes, refresh]);
  const choose = (next: Record<string, OperationalProfileMode>) => {
    setModes(next);
    setResult(null);
    setError(null);
    setPreview(null);
  };
  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const response = await operationalProfilesService.apply({
        competitionId,
        modes,
        fingerprint: preview.fingerprint,
      });
      if (!mounted.current) return;
      setResult(unwrap(response));
      onApplied();
    } catch (caught) {
      if (mounted.current) setError(errorMessage(caught));
    } finally {
      if (mounted.current) {
        setBusy(false);
        setRefresh((value) => value + 1);
      }
    }
  };

  return { modes, preview, result, busy, error, choose, apply };
}
