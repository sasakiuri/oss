import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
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
  const [result, setResult] = useState<OperationalProfileResultDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewRequest, setPreviewRequest] = useState(0);
  // A failed preview shows as text, `Error: …`; a preview never clears the error.
  const query = useScopedQuery<OperationalProfilePreviewDto>(competitionId, {
    fetch: async () => unwrap(await operationalProfilesService.preview({ competitionId, modes })),
    setError,
    clearsError: 'never',
    describeFailure: String,
    refreshSignal: previewRequest,
  });
  const preview = query.data;
  const { visit } = query;
  /** Forgets the preview and previews the current modes again. */
  const previewAgain = () => {
    query.set(null);
    setPreviewRequest((value) => value + 1);
  };
  const choose = (next: Record<string, OperationalProfileMode>) => {
    setModes(next);
    setResult(null);
    setError(null);
    previewAgain();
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
      if (!visit.active) return;
      setResult(unwrap(response));
      onApplied();
    } catch (caught) {
      if (visit.active) setError(errorMessage(caught));
    } finally {
      if (visit.active) {
        setBusy(false);
        previewAgain();
      }
    }
  };

  return { modes, preview, result, busy, error, choose, apply };
}
