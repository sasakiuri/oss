// SPDX-License-Identifier: Apache-2.0
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';
import { availableOperations, procedureActionName } from './procedureActions';
import { ProcedureCaseDetails } from './ProcedureCaseDetails';
import { ProcedureForm } from './ProcedureForm';
import { ProcedureReviewPanel } from './ProcedureReviewPanel';
import { useCaseProcedures } from './useCaseProcedures';

export function CaseProcedures({ session }: { session: BallotSession }) {
  const desk = useCaseProcedures(session);
  const { cases, record, operation, review, busy, error } = desk;
  const pending = review?.request;
  return (
    <section className="space-y-3 border-t border-vscode-border pt-4" aria-label="Case procedures">
      <Button variant="secondary" disabled={busy} onClick={() => void desk.refreshCases()}>
        {cases.items ? 'Refresh assigned cases' : 'Manage assigned cases'}
      </Button>
      {error && <InlineError role="alert">{error}</InlineError>}
      {cases.items && (
        <>
          <h2 className="font-semibold">Assigned cases</h2>
          {!cases.items.length && <p>No cases are visible for this account.</p>}
          <ul>
            {cases.items.map((id) => (
              <li key={id}>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void desk.openCase(id)}>
                  {id}
                </Button>
              </li>
            ))}
          </ul>
          {cases.next && (
            <Button disabled={busy} onClick={() => void desk.moreCases()}>
              More cases
            </Button>
          )}
        </>
      )}
      {record && (
        <>
          <ProcedureCaseDetails
            record={record}
            busy={busy}
            onSaveReferral={() => void desk.saveReferral(record)}
            onOpenNotice={(noticeId) => void desk.openNotice(record.caseId, noticeId)}
          />
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void desk.openCase(record.caseId)}>
            Reload case
          </Button>
          {session.mode === 'ACTIVE' && (
            <fieldset disabled={busy} className="space-y-2">
              {!pending && (
                <>
                  {availableOperations(record).map((op) => (
                    <Button key={op} size="sm" variant="secondary" onClick={() => desk.chooseOperation(op)}>
                      {procedureActionName(record, op)}
                    </Button>
                  ))}
                </>
              )}
              {operation && (
                <ProcedureForm
                  key={record.caseId + operation}
                  record={record}
                  operation={operation}
                  reviewing={Boolean(pending)}
                  onPrepare={(fields) => void desk.prepareReview(record, operation, fields)}
                />
              )}
              {review && (
                <ProcedureReviewPanel
                  review={review}
                  record={record}
                  onConfirm={() => void desk.confirm(review)}
                  onCancel={desk.cancelReview}
                />
              )}
            </fieldset>
          )}
        </>
      )}
    </section>
  );
}
