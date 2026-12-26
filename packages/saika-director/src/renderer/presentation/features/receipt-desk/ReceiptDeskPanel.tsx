// SPDX-License-Identifier: Apache-2.0
import { caseKindLabels } from '../shared/desk/caseKindLabels';
import { Button } from '../shared/common/Button';
import { DeskSessionWarning } from '../shared/common/DeskSessionWarning';
import { InlineError } from '../shared/common/InlineError';
import { PageHeader } from '../shared/layout/PageHeader';
import { PartySubmissions } from './PartySubmissions';
import { ReceiptDetails } from '../shared/desk/ReceiptDetails';
import { ReceiptForm } from './ReceiptForm';
import { useReceiptDesk } from './useReceiptDesk';

export function ReceiptDeskPanel({ onBack }: { onBack: () => void }) {
  const desk = useReceiptDesk();
  const { session, busy, error, receipts, record, pending } = desk;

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
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void desk.connect()}>
              Reconnect
            </Button>
            {session.canReceive ? (
              <ReceiptForm
                key={desk.formVersion}
                context={session.context}
                canLinkAppeal={session.canLinkAppeal}
                busy={busy || pending !== null}
                onError={desk.setError}
                onSubmit={(payload) => void desk.receive(payload)}
              />
            ) : (
              <p>This connection permits reading existing receipts.</p>
            )}
            {pending && (
              <section aria-label="Unconfirmed submission">
                <p>Awaiting confirmation for case {pending.payload.caseId}. Retrying uses the original filing.</p>
                <Button onClick={() => void desk.submit(pending)} disabled={busy}>
                  Retry receipt
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => void desk.openReceipt(pending.payload.caseId)}
                  disabled={busy}
                >
                  Look up this filing
                </Button>
                <Button variant="secondary" onClick={() => desk.editPendingDraft()} disabled={busy}>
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
              <Button variant="secondary" disabled={busy} onClick={() => void desk.refreshReceipts()}>
                Refresh list
              </Button>
              {receipts.items === null && <p className="text-sm">Receipt list unavailable. Refresh to check again.</p>}
              {receipts.items?.length === 0 && <p className="text-sm">No receipts are visible to this clerk.</p>}
              <ul>
                {receipts.items?.map((item) => (
                  <li key={item.caseId}>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void desk.openReceipt(item.caseId)}
                    >
                      {item.receiptNumber} · {caseKindLabels[item.caseKind]} · {item.enteredAt}
                    </Button>
                  </li>
                ))}
              </ul>
              {receipts.next && (
                <Button variant="secondary" disabled={busy} onClick={() => void desk.moreReceipts()}>
                  Load more receipts
                </Button>
              )}
            </section>
            {record && (
              <>
                <ReceiptDetails record={record} />
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void desk.downloadOriginal()}>
                  Download original receipt
                </Button>
                <PartySubmissions key={record.caseId} session={session} receipt={record} />
              </>
            )}
          </>
        ) : (
          <section>
            <p className="mb-2 text-sm">Disconnected</p>
            <Button onClick={() => void desk.connect()} disabled={busy}>
              {busy ? 'Connecting…' : 'Connect to receipt desk'}
            </Button>
          </section>
        )}
      </div>
    </div>
  );
}
