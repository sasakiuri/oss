// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { receiptDeskService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { DeskContext, PartyCommand, ReceiptHistoryEntry } from '@/shared/ipc/contracts/receiptDesk.contract';
import { deskCommandIdentity } from '../shared/desk/deskCommand';
import { useCursorPages } from '../shared/desk/useCursorPages';

function createCommand(payload: PartyCommand['payload']): PartyCommand {
  return { ...deskCommandIdentity(), payload };
}

/**
 * Owns the case history of one receipt and its party submissions: the case revision, the history pages, read when the
 * receipt changes unless it is the first revision, the submission being recorded with its failure and notice, the
 * selected submission kind and the form version, renewed after a recorded submission. One request runs at a time; a
 * failed command forgets the listed history, and a command ending after the panel unmounted changes nothing.
 */
export function usePartySubmissions(context: DeskContext, caseId: string, caseRevision: string) {
  const [revision, setRevision] = useState(caseRevision);
  const entries = useCursorPages<ReceiptHistoryEntry>((entry) => entry.record.entryId);
  const { showFirst } = entries;
  const [pending, setPending] = useState<PartyCommand | null>(null);
  const [failure, setFailure] = useState<'REVISION_CHANGED' | 'EXPIRED' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [commandBusy, setCommandBusy] = useState(false);
  const working = useRef(false);
  const [formKey, setFormKey] = useState(0);
  const [kind, setKind] = useState<PartyCommand['payload']['submissionKind']>('STATEMENT');

  useEffect(() => setRevision(caseRevision), [caseRevision]);
  // The first revision has no history to read; a later one lists its first page.
  const historyQuery = useScopedQuery(`${caseId}:${caseRevision}`, {
    fetch: async () => unwrap(await receiptDeskService.history({ context, caseId, after: null })),
    setError,
    clearsError: 'never',
    failure: 'Could not load case history.',
    onData: showFirst,
    enabled: caseRevision !== '1',
  });
  const { visit } = historyQuery;
  const busy = commandBusy || historyQuery.loading;

  async function run(action: () => Promise<void>) {
    if (working.current || historyQuery.loading) return;
    working.current = true;
    setCommandBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (visit.active) {
        setError(errorMessage(err, 'Could not reach the receipt desk.'));
        entries.clear();
      }
    } finally {
      working.current = false;
      // The in-flight command owns both flags across revisions of this receipt.
      setCommandBusy(false);
    }
  }
  async function refresh(after: string | null) {
    if (after) {
      const page = unwrap(await receiptDeskService.history({ context, caseId, after }));
      if (visit.active) entries.showMore(page);
      return;
    }
    const [headResponse, historyResponse] = await Promise.all([
      receiptDeskService.get({ context, caseId }),
      receiptDeskService.history({ context, caseId, after: null }),
    ]);
    const head = unwrap(headResponse),
      page = unwrap(historyResponse);
    if (visit.active) {
      setRevision(head.caseRevision);
      entries.showFirst(page);
    }
  }

  async function record(submission: PartyCommand) {
    setPending(submission);
    setFailure(null);
    setNotice(null);
    const outcome = unwrap(await receiptDeskService.recordSubmission({ context, submission }));
    if (!visit.active) return;
    if (outcome.status !== 'RECORDED') {
      setFailure(outcome.status);
      setNotice(
        outcome.status === 'REVISION_CHANGED'
          ? 'Another entry changed this case. Review the updated history before recording.'
          : 'The request expired. Review the case before renewing it.',
      );
      await refresh(null);
      return;
    }
    setPending(null);
    setNotice('Submission recorded for review.');
    setFormKey((key) => key + 1);
    setKind('STATEMENT');
    await refresh(null);
  }

  const commands = {
    refresh: () => run(() => refresh(null)),
    loadMore: () => run(() => refresh(entries.next)),
    /** Records the submission payload that `read` returns; a payload that cannot be read becomes the error. */
    submit: (read: () => PartyCommand['payload']) => run(() => record(createCommand(read()))),
    /** Records `submission` again as a new command against the current case revision. */
    recordAgainstRevision: (submission: PartyCommand) =>
      run(() => record(createCommand({ ...submission.payload, expectedCaseRevision: revision }))),
    /** Records `submission` again with the same command. */
    retry: (submission: PartyCommand) => run(() => record(submission)),
    /** Returns to the form, discarding the submission that awaits review. */
    edit: () => {
      setPending(null);
      setNotice(null);
      setFailure(null);
    },
  };

  return { revision, entries, pending, failure, error, notice, busy, formKey, kind, setKind, commands };
}
