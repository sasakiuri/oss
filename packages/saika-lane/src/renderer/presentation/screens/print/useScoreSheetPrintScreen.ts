// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';

import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';
import { reportService } from '@/renderer/services/reportService';
import { errorMessage } from '@/shared/errors/errorMessage';
import { PrintSettingsSchema } from '@/shared/ipc/contracts/settings.contract';

/**
 * The print request in the URL query (session, automatic printing, page size and orientation), the score sheet it
 * names and, for automatic printing, the readiness report to the print owner. A missing session ID and a failed
 * readiness report are shown as the error, like a failed query.
 */
export function useScoreSheetPrintScreen() {
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get('sessionId');
  const autoPrint = params.get('autoPrint') === 'true';
  const pageSizeResult = PrintSettingsSchema.shape.pageSize.safeParse(params.get('pageSize'));
  const pageSize = pageSizeResult.success ? pageSizeResult.data : 'A4';
  const orientation = params.get('landscape') === 'true' ? 'landscape' : 'portrait';

  const scoreSheet = useLoadedValue(
    () =>
      sessionId ? reportService.getScoreSheet({ sessionId }) : Promise.reject(new Error('Session ID is not specified')),
    [sessionId],
  );
  const [printError, setPrintError] = useState<string | null>(null);
  const loading = scoreSheet.loading;
  const loadError = scoreSheet.error === null ? null : errorMessage(scoreSheet.error, 'Failed to retrieve score sheet');
  const error = printError ?? loadError;

  // Child canvases draw in layout effects. Wait for fonts before notifying the print owner.
  useEffect(() => {
    if (!autoPrint || loading) return;
    let cancelled = false;
    void (async () => {
      await document.fonts.ready;
      if (!cancelled) await reportService.printReady(error ? { error: error.slice(0, 2000) } : {});
    })().catch((err: unknown) => {
      if (!cancelled) setPrintError(errorMessage(err, 'Failed to prepare printing'));
    });
    return () => {
      cancelled = true;
    };
  }, [autoPrint, loading, error]);

  return { scoreSheet: scoreSheet.value, loading, error, pageSize, orientation };
}
