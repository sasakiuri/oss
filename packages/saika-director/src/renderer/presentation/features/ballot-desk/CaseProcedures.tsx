// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import { ballotDeskService } from '@/renderer/services';
import { errorMessage, unwrap, unwrapData } from '@/renderer/services/serviceError';
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';
import {
  caseRelations,
  procedureAction,
  type ProcedureRequest,
  type ProcedureView,
} from '@/shared/ipc/contracts/caseProcedure.schema';
import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { WithdrawalDetails } from '../receipt-desk/WithdrawalDetails';
import { ReceiptDetails } from '../receipt-desk/ReceiptDetails';
import { readEvidenceRefs } from '../receipt-desk/receiptEvidence';
import { AppealNoticeReview } from './AppealNoticeReview';

type Operation = ProcedureRequest['action']['operation'];
const names: Record<Operation, string> = {
  RouteCase: 'Select referral procedure',
  LinkCases: 'Link cases',
  ReferToExternalAuthority: 'Record external referral',
  CloseProcedureCase: 'Close with handover',
};

function offeredDecisionClosure(actions?: ProcedureView['deskActions']) {
  if (actions?.acceptedWithdrawal) return 'WITHDRAWAL_ACCEPTED';
  if (actions?.canCloseInadmissible) return 'INADMISSIBLE';
  if (actions?.canCloseResolved) return 'RESOLVED';
  return null;
}

const closureNames = {
  RESOLVED: 'Close resolved case',
  WITHDRAWAL_ACCEPTED: 'Close after accepted withdrawal',
  INADMISSIBLE: 'Close inadmissible appeal',
};

function readAction(record: ProcedureView, op: Operation, form: HTMLFormElement): ProcedureRequest['action'] {
  const data = new FormData(form);
  const value = (name: string) => String(data.get(name) ?? '').trim();
  const lines = (name: string) =>
    value(name)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  const caseId = record.caseId;
  const expectedCaseRevision = record.caseRevision;
  const reason = value('reason');
  let payload;
  switch (op) {
    case 'RouteCase': {
      const policyId = value('policy');
      const hearing = record.deskActions.hearingPolicies?.find((p) => p.policyId === policyId);
      const handoff = record.deskActions.appealMeritsHandoff;
      const merits = handoff?.policyId === policyId ? handoff : undefined;
      const policy = merits ?? hearing ?? record.deskActions.externalProcedures?.find((p) => p.policyId === policyId);
      payload = {
        caseId,
        expectedCaseRevision,
        policyId,
        admissibility: merits || (hearing && value('admission') === 'ADMISSIBLE') ? 'ADMISSIBLE' : 'UNDECIDED',
        ...(policy && { policyPin: policy.policyPin }),
        bodyId: null,
        routeReason: reason,
      };
      break;
    }
    case 'LinkCases':
      payload = {
        caseIds: [
          caseId,
          ...value('others')
            .split(/[\s,]+/)
            .filter(Boolean),
        ],
        relation: value('relation'),
        reason,
      };
      break;
    case 'ReferToExternalAuthority':
      payload = {
        caseId,
        expectedCaseRevision,
        authorityName: value('authority'),
        affectedScope: record.scope,
        reason,
        evidenceRefs: readEvidenceRefs(value('materials')),
      };
      break;
    case 'CloseProcedureCase':
      payload = {
        caseId,
        expectedCaseRevision,
        decisionId: record.decisionHeadId,
        closure: offeredDecisionClosure(record.deskActions) ?? value('closure'),
        reason,
        noticeIds: record.deskActions.noticeIds,
        applicationBarrierId: record.deskActions.applicationBarrierId,
        ...(record.deskActions.canCloseHandover && {
          handover: {
            referralId: record.referral?.referralId,
            responsiblePersonId: value('person'),
            nextAction: value('nextAction'),
            outstandingObligations: lines('outstanding'),
            acceptanceEvidence: readEvidenceRefs(value('acceptance')),
            notificationEvidence: readEvidenceRefs(value('notification')),
          },
        }),
      };
  }
  const action = procedureAction.safeParse({ operation: op, payload });
  if (!action.success) throw new Error('Check ' + action.error.issues[0]?.path.join('.') + '.');
  return action.data;
}

function RoutingFields({ record }: { record: ProcedureView }) {
  const { routePolicyIds, hearingPolicies, externalProcedures } = record.deskActions;
  const [selected, select] = useState(routePolicyIds.length === 1 ? routePolicyIds[0] : '');
  const hearing = hearingPolicies?.find((p) => p.policyId === selected);
  const label =
    record.caseKind === 'APPEAL'
      ? record.deskActions.appealMeritsHandoff
        ? 'Merits authority policy'
        : 'Admissibility authority policy'
      : hearingPolicies?.length
        ? 'Adopted case procedure'
        : 'Adopted external procedure';
  return (
    <>
      <Field label={label}>
        <select
          className={blockInputClass}
          name="policy"
          value={selected}
          onChange={(event) => select(event.target.value)}
          required
        >
          {routePolicyIds.length > 1 && <option value="">Select a procedure</option>}
          {routePolicyIds.map((id) => {
            const roles = hearingPolicies?.find((p) => p.policyId === id)?.authorityRoles;
            const authorities = externalProcedures?.find((p) => p.policyId === id)?.referralAuthorities;
            const names = roles ?? authorities;
            return (
              <option key={id} value={id}>
                {names ? names.join(', ') + ' · ' + id : id}
              </option>
            );
          })}
        </select>
      </Field>
      {externalProcedures?.some((policy) => policy.policyId === selected) && (
        <p>
          Keep the original filing and refer the request to the designated office. Leave the remedy pending until the
          office responds. Use the original receipt to compare any copies it returns.
        </p>
      )}
      {hearing && (
        <div key={selected}>
          <p>
            {record.caseKind} · {hearing.method} · Policy revision {hearing.policyPin.policyRevision}
          </p>
          <Field label="Admissibility finding">
            <select className={blockInputClass} name="admission" defaultValue="UNDECIDED">
              <option value="UNDECIDED">Leave undecided</option>
              <option value="ADMISSIBLE">Admit for hearing</option>
            </select>
          </Field>
        </div>
      )}
    </>
  );
}

function ProcedureForm({
  record,
  operation,
  reviewing,
  onPrepare,
}: {
  record: ProcedureView;
  operation: Operation;
  reviewing: boolean;
  onPrepare: (form: HTMLFormElement) => void;
}) {
  const actions = record.deskActions;
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        onPrepare(event.currentTarget);
      }}
    >
      <fieldset disabled={reviewing} className="space-y-2">
        {operation === 'RouteCase' && <RoutingFields record={record} />}
        {operation === 'LinkCases' && (
          <>
            <Field label="Relation">
              <select name="relation" className={blockInputClass}>
                {caseRelations.map((r) => (
                  <option key={r} value={r}>
                    {r.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Related case IDs">
              <textarea className={blockInputClass} required name="others" />
            </Field>
          </>
        )}
        {operation === 'ReferToExternalAuthority' && (
          <>
            <Field label="Receiving authority">
              <select className={blockInputClass} name="authority">
                {actions.referralAuthorities.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </Field>
            <Field label="Referral evidence (kind and digest per line)">
              <textarea name="materials" className={blockInputClass} />
            </Field>
          </>
        )}
        {operation === 'CloseProcedureCase' && actions.canCloseHandover && (
          <>
            <Field label="Closure">
              <select name="closure" className={blockInputClass}>
                <option value="CLOSED_UNRESOLVED">Closed with outstanding work</option>
                {actions.canCloseAfterReferral !== false && <option value="REFERRED">Closed after referral</option>}
              </select>
            </Field>
            <Field label="Receiving person's ID">
              <input required name="person" className={blockInputClass} />
            </Field>
            <Field label="Next action">
              <textarea required name="nextAction" maxLength={2000} className={blockInputClass} />
            </Field>
            <Field label="Outstanding obligations (one per line)">
              <textarea
                required={actions.canCloseAfterReferral === false}
                name="outstanding"
                className={blockInputClass}
              />
            </Field>
            <Field label="Acceptance evidence (kind and digest per line)">
              <textarea required name="acceptance" className={blockInputClass} />
            </Field>
            <Field label="Notification evidence (kind and digest per line)">
              <textarea required name="notification" className={blockInputClass} />
            </Field>
          </>
        )}
        <Field label="Reason">
          <textarea className={blockInputClass} name="reason" maxLength={2000} required />
        </Field>
      </fieldset>
      {!reviewing && <Button type="submit">Review operation</Button>}
    </form>
  );
}

export function CaseProcedures({ session }: { session: BallotSession }) {
  const [items, setItems] = useState<string[]>([]);
  const [opened, setOpened] = useState(false);
  const [next, setNext] = useState<string | null>(null);
  const [record, setRecord] = useState<ProcedureView | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [review, setReview] = useState<{
    context: BallotSession['context'];
    request: ProcedureRequest;
    cases: ProcedureView[];
  } | null>(null);
  const pending = review?.request;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e, 'The case desk is unavailable.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function list(after: string | null) {
    const result = unwrap(await ballotDeskService.cases({ context: session.context, after }));
    setItems((previous) => (after ? [...previous, ...result.items] : result.items));
    setNext(result.next);
    setOpened(true);
  }
  async function select(caseId: string) {
    setRecord(null);
    setOperation(null);
    setReview(null);
    setRecord(unwrap(await ballotDeskService.procedure({ context: session.context, caseId })));
  }
  async function saveReferral(shown: ProcedureView) {
    const current = unwrap(await ballotDeskService.procedure({ context: session.context, caseId: shown.caseId }));
    const referral = current.referral;
    if (!referral?.evidenceRefs || referral.referralId !== shown.referral?.referralId) {
      setRecord(current);
      throw new Error('The referral has changed or its evidence list is unavailable. Review the case again.');
    }
    const copy = {
      caseId: current.caseId,
      receiptNumber: current.receiptNumber,
      referralId: referral.referralId,
      authorityName: referral.authorityName,
      reason: referral.reason,
      referredAt: referral.referredAt,
      caseRevision: referral.caseRevision,
      evidenceRefs: referral.evidenceRefs,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(copy, null, 2)], { type: 'application/json' }));
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = `referral-${referral.referralId}.json`;
      link.click();
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function openNotice(caseId: string, noticeId: string) {
    try {
      setRecord(unwrap(await ballotDeskService.procedure({ context: session.context, caseId, noticeId })));
    } catch (error) {
      setRecord(null);
      setReview(null);
      setOperation(null);
      throw error;
    }
  }
  async function prepareReview(current: ProcedureView, op: Operation, form: HTMLFormElement) {
    const action = readAction(current, op, form);
    const cases: ProcedureView[] = [];
    if (action.operation === 'LinkCases') {
      const { caseIds } = action.payload;
      if (new Set(caseIds).size !== caseIds.length) throw new Error('Enter each case ID only once.');
      for (const caseId of caseIds) {
        cases.push(
          caseId === current.caseId
            ? current
            : unwrap(await ballotDeskService.procedure({ context: session.context, caseId })),
        );
      }
    }
    setReview({
      context: session.context,
      request: {
        commandId: crypto.randomUUID(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        targetId: current.caseId,
        action,
      },
      cases,
    });
  }
  const available = record?.deskActions;
  const decisionClosure = offeredDecisionClosure(available);
  const operations: Operation[] = [];
  if (available?.routePolicyIds.length) operations.push('RouteCase');
  if (available?.canLink) operations.push('LinkCases');
  if (available?.referralAuthorities.length) operations.push('ReferToExternalAuthority');
  if (available?.canCloseHandover || decisionClosure) operations.push('CloseProcedureCase');
  function actionName(op: Operation) {
    if (op === 'CloseProcedureCase' && decisionClosure) return closureNames[decisionClosure];
    if (op === 'RouteCase') {
      if (record?.caseKind === 'APPEAL')
        return available?.appealMeritsHandoff
          ? 'Route admitted appeal for hearing'
          : 'Route appeal for admissibility review';
      if (available?.hearingPolicies?.length)
        return record?.lifecycle === 'ROUTED' ? 'Review admissibility' : 'Route case for hearing';
    }
    return names[op];
  }
  return (
    <section className="space-y-3 border-t border-vscode-border pt-4" aria-label="Case procedures">
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setRecord(null);
            setReview(null);
            setOperation(null);
            setItems([]);
            await list(null);
          })
        }
      >
        {opened ? 'Refresh assigned cases' : 'Manage assigned cases'}
      </Button>
      {error && <InlineError role="alert">{error}</InlineError>}
      {opened && (
        <>
          <h2 className="font-semibold">Assigned cases</h2>
          {!items.length && <p>No cases are visible for this account.</p>}
          <ul>
            {items.map((id) => (
              <li key={id}>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => select(id))}>
                  {id}
                </Button>
              </li>
            ))}
          </ul>
          {next && (
            <Button disabled={busy} onClick={() => void run(() => list(next))}>
              More cases
            </Button>
          )}
        </>
      )}
      {record && (
        <>
          <ReceiptDetails record={record} />
          {record.decisionHeadId && (
            <>
              <p>Issued decision · {record.decisionHeadId}</p>
              <p>
                Decision service · {record.deskActions.noticeState?.replaceAll('_', ' ').toLowerCase() ?? 'unrecorded'}
              </p>
            </>
          )}
          {record.referral?.evidenceRefs && (
            <Button disabled={busy} onClick={() => void run(() => saveReferral(record))}>
              Save referral for {record.referral.authorityName}
            </Button>
          )}
          <p>Case revision {record.caseRevision}</p>
          {available?.acceptedWithdrawal && <WithdrawalDetails withdrawal={available.acceptedWithdrawal} />}
          {available?.appealMeritsHandoff && (
            <p>Admission decision · {available.appealMeritsHandoff.admissionDecisionId}</p>
          )}
          {available?.rehearingOrder && (
            <section aria-label="Remitted issues">
              <p>Remand decision · {available.rehearingOrder.decisionId}</p>
              <p>Original decision · {available.rehearingOrder.originalDecisionId}</p>
              <ul>
                {available.rehearingOrder.unresolvedIssues.map((issue, index) => (
                  <li key={index}>{issue}</li>
                ))}
              </ul>
            </section>
          )}
          {record.deskActions.latestTranslationCorrectionId && (
            <section aria-label="Translation correction">
              <p>Corrected translation · Entry {record.deskActions.latestTranslationCorrectionId}</p>
              <p>
                Check the original and available translations for changes to the reasons, what recipients understood,
                and any applicable deadline.
              </p>
            </section>
          )}
          {record.caseKind === 'APPEAL' &&
            (available?.appealReview ? (
              <section aria-label="Appeal procedure" className="space-y-1">
                <p>
                  Decision under review {available.appealReview.decisionId} · Revision{' '}
                  {available.appealReview.decisionRevision}
                </p>
                <p>
                  {available.appealReview.ordinaryAppealAllowed
                    ? 'The adopted procedure permits ordinary appeals.'
                    : 'The adopted procedure restricts ordinary appeals.'}
                </p>
                <p>
                  {available.appealReview.automaticStay === 'NONE'
                    ? 'Automatic stay on filing · None'
                    : available.appealReview.automaticStay === 'RULE_DEFINED_SCOPE'
                      ? 'Automatic stay on filing · Scope defined by the issuing rule'
                      : 'Check the issuing procedure for an automatic stay on filing.'}
                </p>
                <p>
                  {available.appealReview.standing
                    ? 'Eligible claimants under the issuing procedure · ' +
                      available.appealReview.standing.map((category) => category.replaceAll('_', ' ')).join(', ')
                    : 'Check the issuing procedure for eligible claimants.'}
                </p>
                {record.representation && (
                  <p>
                    Verify the representative’s authority. Claimed relationship · {record.representation.relationship}
                  </p>
                )}
                {available.appealReview.correctionAuthority ? (
                  <p>
                    Separate clerical correction authority ·{' '}
                    {available.appealReview.correctionAuthority.authorityRoles.join(', ')}
                    {' · Policy '}
                    {available.appealReview.correctionAuthority.policyId}
                    {' · Revision '}
                    {available.appealReview.correctionAuthority.policyRevision}
                  </p>
                ) : available.appealReview.correctionAuthority === null ? (
                  <p>The original appeal procedure names no separate clerical correction authority.</p>
                ) : null}
                <p>Admissibility authority policy · {available.appealReview.admissibilityAuthorityPolicyId}</p>
                <p>
                  Finality rules ·{' '}
                  {available.appealReview.finalityRuleRefs.map((ref) => ref.edition + ' ' + ref.clause).join(', ')}
                </p>
                <AppealNoticeReview
                  record={record}
                  busy={busy}
                  openNotice={(noticeId) => void run(() => openNotice(record.caseId, noticeId))}
                />
              </section>
            ) : (
              <p>The original decision and its adopted appeal procedure require review.</p>
            ))}
          {available?.officeCopyDelivery ? (
            <section aria-label="Temporary document copy collection point">
              <p>
                Copy collection point · {available.officeCopyDelivery.change.fromDesk} →{' '}
                {available.officeCopyDelivery.change.toDesk}
              </p>
              <p>At last load · {available.officeCopyDelivery.state.toLowerCase().replaceAll('_', ' ')}</p>
              <p>
                {available.officeCopyDelivery.change.validFrom} to {available.officeCopyDelivery.change.validUntil}
              </p>
              <p>
                {available.officeCopyDelivery.change.ruleRef.edition} ·{' '}
                {available.officeCopyDelivery.change.ruleRef.clause}
              </p>
              <p>{available.officeCopyDelivery.change.impact}</p>
              <p>Recheck · {available.officeCopyDelivery.change.recheckCondition}</p>
              {available.officeCopyDelivery.change.correction && (
                <div>
                  <p>Correction assigned to {available.officeCopyDelivery.change.correction.responsiblePersonId}</p>
                  <p>Due {available.officeCopyDelivery.change.correction.dueAt}</p>
                  <p>Work order {available.officeCopyDelivery.change.correction.workOrderCaseId}</p>
                </div>
              )}
              <p className="break-all">Change digest · {available.officeCopyDelivery.change.changeDigest}</p>
            </section>
          ) : null}
          {available?.decisionEffectStatus && (
            <p role="status">
              Decision effects ·{' '}
              {available.decisionEffectStatus === 'MANUAL_RECONCILIATION_REQUIRED'
                ? 'Manual reconciliation required'
                : available.decisionEffectStatus.replaceAll('_', ' ').toLowerCase()}
            </p>
          )}
          {available?.decisionEffectStatus === 'PARTIALLY_APPLIED' &&
            available.entryApplicationReview &&
            !available.entryApplicationReview.pendingEntryIds.length &&
            !available.entryApplicationReview.changedEntryIds.length && (
              <p>All entries have reported application. Official confirmation is pending.</p>
            )}
          {available?.entryApplicationReview?.pendingEntryIds.length ? (
            <p className="break-all">
              Entries awaiting application · {available.entryApplicationReview.pendingEntryIds.join(', ')}
            </p>
          ) : null}
          {available?.entryApplicationReview?.changedEntryIds.length ? (
            <p className="break-all">
              Entries revised since application · {available.entryApplicationReview.changedEntryIds.join(', ')}
            </p>
          ) : null}
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void run(() => select(record.caseId))}>
            Reload case
          </Button>
          {session.mode === 'ACTIVE' && (
            <fieldset disabled={busy} className="space-y-2">
              {!pending && (
                <>
                  {operations.map((op) => (
                    <Button
                      key={op}
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setOperation(op);
                        setError('');
                      }}
                    >
                      {actionName(op)}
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
                  onPrepare={(form) => void run(() => prepareReview(record, operation, form))}
                />
              )}
              {pending && (
                <div className="space-y-2">
                  <h3 className="font-semibold">Review {actionName(pending.action.operation).toLowerCase()}</h3>
                  <section aria-label="Reviewed records desk">
                    <p>Records desk · {review.context.origin}</p>
                    {review.context.profileId && <p>Profile · {review.context.profileId}</p>}
                    <p>Meet · {review.context.meetId}</p>
                    <p>Receipt · {record.receiptNumber}</p>
                  </section>
                  {pending.action.operation === 'LinkCases' && (
                    <section aria-label="Cases to link" className="space-y-2">
                      <p>
                        {pending.action.payload.relation.replaceAll('_', ' ')} · {pending.action.payload.reason}
                      </p>
                      <ul className="space-y-2">
                        {review.cases.map((target) => (
                          <li key={target.caseId}>
                            <p>
                              Receipt {target.receiptNumber}
                              {target.sourceReceiptNumber && ` · ${target.sourceReceiptNumber}`}
                            </p>
                            <p>{target.reporterDescription ?? target.reportedByRef ?? 'Reporter not recorded'}</p>
                            <p className="whitespace-pre-wrap">{target.facts}</p>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {pending.action.operation === 'RouteCase' && (
                    <div>
                      <p>Procedure · {pending.action.payload.policyId}</p>
                      <p>Admissibility · {pending.action.payload.admissibility}</p>
                      <p>Reason · {pending.action.payload.routeReason}</p>
                    </div>
                  )}
                  {pending.action.operation === 'CloseProcedureCase' && !('handover' in pending.action.payload) && (
                    <div>
                      <p>Decision {pending.action.payload.decisionId}</p>
                      <p>Service records · {pending.action.payload.noticeIds.join(', ')}</p>
                      <p>Closure reason · {pending.action.payload.reason}</p>
                    </div>
                  )}
                  {pending.action.operation === 'CloseProcedureCase' && record.referral && (
                    <p>
                      Transfer to {record.referral.authorityName} · Referral {record.referral.referralId}
                    </p>
                  )}
                  <Button
                    onClick={() =>
                      void run(async () => {
                        const result = unwrapData(
                          await ballotDeskService.recordProcedure({ context: review.context, request: pending }),
                          'The case acknowledgement is missing.',
                        );
                        await select(result);
                      })
                    }
                  >
                    Confirm operation
                  </Button>
                  <Button variant="secondary" onClick={() => setReview(null)}>
                    Cancel
                  </Button>
                </div>
              )}
            </fieldset>
          )}
        </>
      )}
    </section>
  );
}
