// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { receiptDeskService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type {
  DeskReceipt,
  DeskReceiptCommand,
  DeskReceiptSummary,
  DeskSession,
} from '@/shared/ipc/contracts/receiptDesk.contract';
import { downloadFile } from '../shared/common/downloadFile';
import { deskCommandIdentity } from '../shared/desk/deskCommand';
import { useCursorPages } from '../shared/desk/useCursorPages';
import { useDeskSession } from '../shared/desk/useDeskSession';

/**
 * The receipt desk: its connection, the clerk's receipts, the selected receipt and a filing awaiting confirmation. A
 * failed request forgets the receipts but keeps the connection and the unconfirmed filing for a retry.
 */
export function useReceiptDesk() {
  const receipts = useCursorPages<DeskReceiptSummary>((item) => item.caseId);
  const [record, setRecord] = useState<DeskReceipt | null>(null);
  // A new version gives the clerk a new, empty filing form.
  const [formVersion, setFormVersion] = useState(0);
  const [pending, setPending] = useState<DeskReceiptCommand | null>(null);
  const desk = useDeskSession<DeskSession>({
    expiredMessage: 'The Director session expired. Sign in to reopen your receipts.',
    failureMessage: (caught) => errorMessage(caught, 'The receipt desk is unavailable.'),
    onFailure: () => {
      setRecord(null);
      receipts.clear();
    },
    onEnd: () => {
      setRecord(null);
      setPending(null);
      receipts.clear();
    },
  });
  const { session, run } = desk;

  const list = (after: string | null) =>
    run(async (current) => {
      if (!session) return;
      const page = unwrap(await receiptDeskService.list({ context: session.context, after }));
      if (!current()) return;
      if (after) receipts.showMore(page);
      else receipts.showFirst(page);
    });
  const get = (caseId: string) =>
    run(async (current) => {
      if (!session) return;
      const detail = unwrap(await receiptDeskService.get({ context: session.context, caseId }));
      if (current()) {
        setRecord(detail);
        if (pending?.payload.caseId === caseId) {
          setPending(null);
          setFormVersion((n) => n + 1);
        }
      }
    });
  /** Sends a filing, or sends an unconfirmed filing again with its original command. */
  const submit = (command: DeskReceiptCommand) =>
    run(async (current) => {
      if (!session) return;
      setPending(command);
      const caseId = unwrap(await receiptDeskService.receive({ context: session.context, ...command }));
      if (!current()) return;
      setPending(null);
      setFormVersion((n) => n + 1);
      const detail = unwrap(await receiptDeskService.get({ context: session.context, caseId }));
      if (current()) {
        setRecord(detail);
        receipts.update((items) => [detail, ...items.filter((item) => item.caseId !== caseId)]);
      }
    });

  return {
    session,
    busy: desk.busy,
    error: desk.error,
    setError: desk.setError,
    receipts: { items: receipts.items, next: receipts.next },
    record,
    pending,
    formVersion,
    /** Connects, or connects again; a filing awaiting confirmation is dropped when the desk or clerk changed. */
    connect: () =>
      run(async (current) => {
        const connected = unwrap(await receiptDeskService.connect());
        const page = unwrap(await receiptDeskService.list({ context: connected.context, after: null }));
        if (current()) {
          if (
            session &&
            (session.profileId !== connected.profileId ||
              session.context.serverPublicKeySha256 !== connected.context.serverPublicKeySha256 ||
              session.context.origin !== connected.context.origin ||
              session.context.meetId !== connected.context.meetId ||
              session.context.workspaceId !== connected.context.workspaceId ||
              session.context.principalId !== connected.context.principalId)
          ) {
            setPending(null);
            setFormVersion((n) => n + 1);
          }
          desk.setSession(connected);
          receipts.showFirst(page);
          setRecord(null);
        }
      }),
    refreshReceipts: () => list(null),
    moreReceipts: () => list(receipts.next),
    openReceipt: get,
    /** Saves the selected receipt's original; a failure keeps the receipts shown. */
    downloadOriginal: () =>
      run(
        async (current) => {
          if (!session || !record) return;
          const original = unwrap(
            await receiptDeskService.original({ context: session.context, caseId: record.caseId }),
          );
          if (!current()) return;
          if (original.receiptNumber !== record.receiptNumber)
            throw new Error('The original receipt number has changed.');
          downloadFile(
            'receipt-' + original.receiptNumber + '.json',
            new Blob([JSON.stringify(original, null, 2) + '\n'], { type: 'application/json' }),
          );
        },
        { keepOnFailure: true },
      ),
    receive: (payload: DeskReceiptCommand['payload']) => submit({ ...deskCommandIdentity(), payload }),
    submit,
    /** Returns the unconfirmed filing to its form; the form keeps the original draft. */
    editPendingDraft: () => setPending(null),
  };
}
