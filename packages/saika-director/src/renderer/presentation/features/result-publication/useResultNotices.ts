import { useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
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
 * and one error cover the read and the commands.
 */
export function useResultNotices({ eventId, resultScope }: ResultNoticeScope) {
  const [data, setData] = useState<ResultNoticeRegisterDto | null>(null);
  const { busy, error, run } = useAsyncAction();
  useEffect(() => {
    let active = true;
    void run(async () => {
      const loaded = unwrap(await resultPublicationService.getNoticeRegister({ eventId, resultScope }));
      if (active) setData(loaded);
    });
    return () => {
      active = false;
    };
  }, [eventId, resultScope, run]);
  /** Records a delivery or follow-up; resolves `true` when it was saved. */
  async function save(input: RecordResultNotice) {
    return run(async () => setData(unwrap(await resultPublicationService.recordNotice(input))));
  }
  /** Prepares the recipient notice of `request` and hands it to `onPrepared`. */
  function prepare(request: ResultNoticeRequest, onPrepared: (notice: PublicResultNotice) => void) {
    return run(async () => {
      const notice = unwrap(await resultPublicationService.prepareNotice(request));
      onPrepared(notice);
    });
  }
  return { data, busy, error, save, prepare };
}
