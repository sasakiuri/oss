import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { resultPublicationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  PublicResultNotice,
  RecordResultNotice,
  ResultNoticeRegisterDto,
  ResultNoticeRequest,
  ResultNoticeScope,
} from '@/shared/ipc/contracts/resultNotice.schema';

/**
 * Owns the result notice register of one event and result scope, read when the scope changes, and the commands that
 * prepare a recipient notice and record a delivery or a follow-up, which answers with the register. One busy state
 * and one error cover the read and the commands; a read of a replaced scope changes neither.
 */
export function useResultNotices({ eventId, resultScope }: ResultNoticeScope) {
  const { busy, error, setError, run } = useAsyncAction();
  const query = useScopedQuery<ResultNoticeRegisterDto>(`${eventId}:${resultScope}`, {
    fetch: async () => unwrap(await resultPublicationService.getNoticeRegister({ eventId, resultScope })),
    setError,
  });
  /** Records a delivery or follow-up; resolves `true` when it was saved. */
  async function save(input: RecordResultNotice) {
    return run(async () => query.setNewest(unwrap(await resultPublicationService.recordNotice(input))));
  }
  /** Prepares the recipient notice of `request` and hands it to `onPrepared`. */
  function prepare(request: ResultNoticeRequest, onPrepared: (notice: PublicResultNotice) => void) {
    return run(async () => {
      const notice = unwrap(await resultPublicationService.prepareNotice(request));
      onPrepared(notice);
    });
  }
  return { data: query.data, busy: busy || query.loading, error, save, prepare };
}
