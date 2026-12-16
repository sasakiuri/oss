import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { qualificationMalfunctionsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { MalfunctionScoreSheetInputDto } from '@/shared/ipc/contracts';

export interface SaveMalfunctionScoreSheetPayload {
  readonly id: string;
  readonly expectedDigest: string;
  readonly input: MalfunctionScoreSheetInputDto;
}

/**
 * Owns the saved score calculations of one malfunction case and the calls of the calculation view. A failed list
 * query reports through `setError` but never clears it: the view's actions own that error. The calls throw on
 * failure, except `readCase`.
 */
export function useMalfunctionScoreSheets(caseId: string, setError: (message: string) => void) {
  const sheets = useScopedQuery(caseId, {
    fetch: async () => unwrap(await qualificationMalfunctionsService.listScoreSheets({ caseId })),
    setError: (message) => {
      if (message !== null) setError(message);
    },
  });

  return {
    sheets: sheets.data ?? [],
    /** Reads the saved calculations again; a failure is reported, not thrown. */
    reloadSheets: sheets.reload,
    preview: async (input: MalfunctionScoreSheetInputDto) =>
      unwrap(await qualificationMalfunctionsService.previewScoreSheet(input)),
    save: async (payload: SaveMalfunctionScoreSheetPayload) =>
      unwrap(await qualificationMalfunctionsService.saveScoreSheet(payload)),
    exportSheet: async (id: string) => unwrap(await qualificationMalfunctionsService.exportScoreSheet({ id })),
    /** Reads the case again; resolves null when it cannot be read. */
    readCase: async () => {
      const response = await qualificationMalfunctionsService.getById({ caseId });
      return response.success ? response.data : null;
    },
  };
}
