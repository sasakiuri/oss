// SPDX-License-Identifier: MIT
import { caseKindLabels } from '../shared/desk/caseKindLabels';
import { useEffect, useRef, useState } from 'react';
import { useOperatorChange } from '@/renderer/presentation/hooks/useOperatorChange';
import { receiptDeskService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type {
  DeskReceipt,
  DeskReceiptCommand,
  DeskReceiptSummary,
  DeskSession,
} from '@/shared/ipc/contracts/receiptDesk.contract';
import { Button } from '../shared/common/Button';
import { DeskSessionWarning } from '../shared/common/DeskSessionWarning';
import { InlineError } from '../shared/common/InlineError';
import { PageHeader } from '../shared/layout/PageHeader';
import { PartySubmissions } from './PartySubmissions';
import { ReceiptDetails } from '../shared/desk/ReceiptDetails';
import { ReceiptForm } from './ReceiptForm';

export function ReceiptDeskPanel({ onBack }: { onBack: () => void }) {
  const [session, setSession] = useState<DeskSession | null>(null);
  const [record, setRecord] = useState<DeskReceipt | null>(null);
  const [items, setItems] = useState<DeskReceiptSummary[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [formVersion, setFormVersion] = useState(0);
  const [pending, setPending] = useState<DeskReceiptCommand | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const epoch = useRef(0);

  async function run(action: (current: () => boolean) => Promise<void>, clearReceiptsOnError = true) {
    const selected = ++epoch.current;
    const current = () => epoch.current === selected;
    setError(null);
    setBusy(true);
    try {
      await action(current);
    } catch (caught) {
      if (current()) {
        setError(errorMessage(caught, 'The receipt desk is unavailable.'));
        if (clearReceiptsOnError) {
          setRecord(null);
          setItems(null);
          setNext(null);
        }
      }
    } finally {
      if (current()) setBusy(false);
    }
  }

  // Ends the connection and forgets the clerk's receipts and pending submission; requests in flight are ignored.
  const disconnect = (message: string | null) => {
    epoch.current++;
    setSession(null);
    setRecord(null);
    setPending(null);
    setItems(null);
    setNext(null);
    setBusy(false);
    setError(message);
  };
  useEffect(() => {
    if (!session) return;
    const timer = window.setTimeout(
      () => disconnect('The Director session expired. Sign in to reopen your receipts.'),
      Math.max(0, Date.parse(session.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [session]);
  // The receipts belong to the clerk who connected; another operator connects again.
  useOperatorChange(() => disconnect(null));
  useEffect(
    () => () => {
      epoch.current++;
    },
    [],
  );

  const connect = () =>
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
        setSession(connected);
        setItems(page.items);
        setNext(page.next);
        setRecord(null);
      }
    });
  const list = (after: string | null) =>
    run(async (current) => {
      if (!session) return;
      const page = unwrap(await receiptDeskService.list({ context: session.context, after }));
      if (current()) {
        setItems((existing) =>
          after && existing
            ? [...existing, ...page.items.filter((item) => !existing.some((saved) => saved.caseId === item.caseId))]
            : page.items,
        );
        setNext(page.next);
      }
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
  const downloadOriginal = () =>
    run(async (current) => {
      if (!session || !record) return;
      const original = unwrap(await receiptDeskService.original({ context: session.context, caseId: record.caseId }));
      if (!current()) return;
      if (original.receiptNumber !== record.receiptNumber) throw new Error('The original receipt number has changed.');
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(original, null, 2) + '\n'], { type: 'application/json' }),
      );
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'receipt-' + original.receiptNumber + '.json';
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
    }, false);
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
        setItems((existing) => existing && [detail, ...existing.filter((item) => item.caseId !== caseId)]);
      }
    });

  return (
    <div className="min-h-full">
      <PageHeader
        title="Receipt desk"
        actions={
          <Button variant="secondary" onClick={onBack}>
            Championships
          </Button>
        }
      />
      <div className="mx-auto max-w-4xl space-y-5 p-5">
        <p>Recording a filing acknowledges receipt. Admissibility and the decision are determined separately.</p>
        <p className="text-sm">
          Report a safety concern to the venue safety officer in person, or ask the local desk to contact them. You can
          do this without signing in.
        </p>
        <p className="text-sm">
          If the Node is unavailable, make an oral or paper filing at the designated local desk. Preserve its number,
          original statement and times for later entry.
        </p>
        {error && <InlineError role="alert">{error}</InlineError>}
        {session ? (
          <>
            <section
              className="sticky top-0 z-10 space-y-1 break-words border-b border-l-2 border-vscode-border bg-vscode-bg py-2 pl-3 text-sm"
              aria-label="Receipt desk connection"
            >
              <p>
                {busy ? 'Contacting Node…' : error ? 'Last request failed' : 'Connected'} · {session.mode} ·{' '}
                {session.context.origin}
              </p>
              <p>
                Workspace {session.context.workspaceId} · Meet {session.context.meetId}
              </p>
              <p>Clerk {session.context.principalId}</p>
              <DeskSessionWarning expiresAt={session.expiresAt} />
            </section>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void connect()}>
              Reconnect
            </Button>
            {session.canReceive ? (
              <ReceiptForm
                key={formVersion}
                context={session.context}
                canLinkAppeal={session.canLinkAppeal}
                busy={busy || pending !== null}
                onError={setError}
                onSubmit={(payload) =>
                  void submit({
                    commandId: crypto.randomUUID(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    payload,
                  })
                }
              />
            ) : (
              <p>This connection permits reading existing receipts.</p>
            )}
            {pending && (
              <section aria-label="Unconfirmed submission">
                <p>Awaiting confirmation for case {pending.payload.caseId}. Retrying uses the original filing.</p>
                <Button onClick={() => void submit(pending)} disabled={busy}>
                  Retry receipt
                </Button>
                <Button variant="secondary" onClick={() => void get(pending.payload.caseId)} disabled={busy}>
                  Look up this filing
                </Button>
                <Button variant="secondary" onClick={() => setPending(null)} disabled={busy}>
                  Edit original draft
                </Button>
              </section>
            )}
            <section className="space-y-2 border-t border-vscode-border pt-3">
              <h2 className="text-sm font-semibold">My receipts</h2>
              <p className="text-sm">
                This list covers your electronic receipts. Check other receiving desks and unsynchronized paper
                registers before closing intake.
              </p>
              <Button variant="secondary" disabled={busy} onClick={() => void list(null)}>
                Refresh list
              </Button>
              {items === null && <p className="text-sm">Receipt list unavailable. Refresh to check again.</p>}
              {items?.length === 0 && <p className="text-sm">No receipts are visible to this clerk.</p>}
              <ul>
                {items?.map((item) => (
                  <li key={item.caseId}>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void get(item.caseId)}>
                      {item.receiptNumber} · {caseKindLabels[item.caseKind]} · {item.enteredAt}
                    </Button>
                  </li>
                ))}
              </ul>
              {next && (
                <Button variant="secondary" disabled={busy} onClick={() => void list(next)}>
                  Load more receipts
                </Button>
              )}
            </section>
            {record && (
              <>
                <ReceiptDetails record={record} />
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void downloadOriginal()}>
                  Download original receipt
                </Button>
                <PartySubmissions key={record.caseId} session={session} receipt={record} />
              </>
            )}
          </>
        ) : (
          <section>
            <p className="mb-2 text-sm">Disconnected</p>
            <Button onClick={() => void connect()} disabled={busy}>
              {busy ? 'Connecting…' : 'Connect to receipt desk'}
            </Button>
          </section>
        )}
      </div>
    </div>
  );
}
