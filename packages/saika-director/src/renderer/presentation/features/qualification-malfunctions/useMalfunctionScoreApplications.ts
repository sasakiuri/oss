import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { malfunctionScoreApplicationsService, qualificationMalfunctionsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  MalfunctionScoreApplicationHistoryDto,
  MalfunctionScoreApplicationRequestDto,
} from '@/shared/ipc/contracts';

export interface ApplyMalfunctionScorePayload {
  readonly id: string;
  readonly request: MalfunctionScoreApplicationRequestDto;
  readonly expectedDigest: string;
  readonly confirmed: true;
}

export interface WithdrawMalfunctionScorePayload {
  readonly id: string;
  readonly applicationId: string;
  readonly officialName: string;
  readonly officialRole: MalfunctionScoreApplicationRequestDto['officialRole'];
  readonly statement: string;
}

const noHistory: readonly MalfunctionScoreApplicationHistoryDto[] = [];

/**
 * Owns the score applications of one malfunction case and the calls of the application view. The history is read
 * each time the view opens; a failed read reports through `setError` but never clears it. The calls throw on failure.
 * `apply` and `withdraw` then read the history and the case again and resolve with the case.
 */
export function useMalfunctionScoreApplications(caseId: string, open: boolean, setError: (message: string) => void) {
  const history = useScopedQuery(`${caseId}:${open ? 'open' : 'closed'}`, {
    fetch: async () => (open ? unwrap(await malfunctionScoreApplicationsService.list({ caseId })) : noHistory),
    setError: (message) => {
      if (message !== null) setError(message);
    },
  });

  const refresh = async () => {
    history.set(unwrap(await malfunctionScoreApplicationsService.list({ caseId })));
    return unwrap(await qualificationMalfunctionsService.getById({ caseId }));
  };

  return {
    history: history.data ?? noHistory,
    preview: async (request: MalfunctionScoreApplicationRequestDto) =>
      unwrap(await malfunctionScoreApplicationsService.preview(request)),
    apply: async (payload: ApplyMalfunctionScorePayload) => {
      unwrap(await malfunctionScoreApplicationsService.apply(payload));
      return refresh();
    },
    withdraw: async (payload: WithdrawMalfunctionScorePayload) => {
      unwrap(await malfunctionScoreApplicationsService.withdraw(payload));
      return refresh();
    },
  };
}
