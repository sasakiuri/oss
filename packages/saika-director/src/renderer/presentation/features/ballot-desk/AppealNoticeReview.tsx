// SPDX-License-Identifier: Apache-2.0
import type { ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';
import { compareAppealDeadline } from './appealDeadline';

export function AppealNoticeReview({
  record,
  busy,
  openNotice,
}: {
  record: ProcedureView;
  busy: boolean;
  openNotice: (noticeId: string) => void;
}) {
  const source = record.deskActions.appealSource;
  if (!source) return null;
  const { deadlinePolicy, service } = source;
  const notice = record.selectedAppealNotice;
  const personalReceipt =
    notice?.purpose === 'DECISION_SERVICE' &&
    notice.service?.event === 'RECEIVED' &&
    notice.recipientRefs.length === 1 &&
    notice.recipientRefs[0] === record.reportedByRef
      ? notice.fact
      : null;
  return (
    <section aria-label="Original decision notices" className="space-y-1 border-t border-vscode-border pt-2">
      <h3 className="font-semibold">Original decision notices</h3>
      <p>Original receipt · {source.receiptNumber}</p>
      {deadlinePolicy ? (
        <>
          <p>
            Appeal deadline rule · {deadlinePolicy.trigger.replaceAll('_', ' ')} ·{' '}
            {deadlinePolicy.boundary.replaceAll('_', ' ')}
          </p>
          {deadlinePolicy.durationSeconds !== null && <p>Interval (seconds) · {deadlinePolicy.durationSeconds}</p>}
          {deadlinePolicy.fixedAt && <p>Fixed time · {deadlinePolicy.fixedAt}</p>}
          {['FIXED_TIME', 'PERSONAL_NOTICE'].includes(deadlinePolicy.trigger) && (
            <>
              <p>
                Appeal received · {record.received.occurredAt ?? 'Unknown'} · Uncertainty (ms) ·{' '}
                {record.received.uncertaintyMs ?? 'Unknown'}
              </p>
              <p>
                {deadlinePolicy.trigger === 'FIXED_TIME'
                  ? 'Against the fixed deadline'
                  : 'Against the selected delivery receipt'}{' '}
                · {compareAppealDeadline(deadlinePolicy, record.received, personalReceipt)}
              </p>
            </>
          )}
          <p>
            Rule · {deadlinePolicy.ruleRefs.map((r) => r.edition + ' ' + r.clause).join(', ')} ·{' '}
            {deadlinePolicy.policyId}
          </p>
        </>
      ) : (
        <p>The issuing appeal procedure specifies no deadline policy.</p>
      )}
      {deadlinePolicy?.trigger === 'BEFORE_NEXT_ACTION' ? (
        <>
          <p>Compare the order of the filing and the next action using the original records.</p>
          {record.evidenceRefs.length ? (
            <ul className="space-y-1 break-words" aria-label="Evidence cited by the appeal">
              {record.evidenceRefs.map((ref, index) => (
                <li key={index}>
                  {ref.kind} · {ref.digest}
                </li>
              ))}
            </ul>
          ) : (
            <p>The appeal receipt cites no evidence.</p>
          )}
        </>
      ) : (
        <p>The appointed official reviews timeliness using the applicable rule and evidence.</p>
      )}
      {service ? (
        <>
          <p>
            Service status · {service.noticeState?.replaceAll('_', ' ') ?? 'Unrecorded'} · Revision{' '}
            {service.statusRevision}
          </p>
          {service.noticeIds.length ? (
            <Field label="Notice evidence">
              <select
                className={blockInputClass}
                disabled={busy}
                value={notice?.noticeId ?? ''}
                onChange={(e) => openNotice(e.target.value)}
              >
                <option value="" disabled>
                  Select a notice
                </option>
                {service.noticeIds.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <p>No notice has been recorded.</p>
          )}
        </>
      ) : (
        <p>Notice evidence is unavailable under this assignment or procedure.</p>
      )}
      {notice && (
        <div className="space-y-1 break-words">
          <p>
            {notice.service?.event ?? 'Service event unrecorded'} · {notice.channel.replaceAll('_', ' ')} ·{' '}
            {notice.purpose.replaceAll('_', ' ')}
          </p>
          <p>
            Occurred · {notice.fact.occurredAt ?? 'Unknown'} · Basis {notice.fact.basis.replaceAll('_', ' ')}
          </p>
          {notice.fact.uncertaintyMs !== null && <p>Time uncertainty · {notice.fact.uncertaintyMs} ms</p>}
          <p>Evidence recorded · {notice.fact.recordedAt}</p>
          {notice.serviceEntry && (
            <>
              <p>
                Entered in ledger · {notice.serviceEntry.recordedAt} · {notice.serviceEntry.recordedByPersonId}
              </p>
              <p>Notice deadline review · {notice.serviceEntry.deadlineReview.replaceAll('_', ' ')}</p>
            </>
          )}
          <p>Recipients · {notice.recipientRefs.join(', ')}</p>
          {notice.service?.sourceNoticeId && <p>Original dispatch · {notice.service.sourceNoticeId}</p>}
          {notice.service?.copyCorrection && (
            <>
              <p>Corrected notice · {notice.service.copyCorrection.originalNoticeId}</p>
              <p>Corrected fields · {notice.service.copyCorrection.changedFields.join(', ')}</p>
              <p>Reason · {notice.service.copyCorrection.reason}</p>
              <p>
                Correction authority · {notice.service.copyCorrection.authorityPolicyId} · Revision{' '}
                {notice.service.copyCorrection.policyRevision}
              </p>
            </>
          )}
          <p>Served content · {notice.servedContentDigest}</p>
          {notice.fact.evidenceRefs.map((ref, i) => (
            <p key={i}>
              Evidence · {ref.kind} · {ref.digest}
            </p>
          ))}
          {notice.service?.copyVerificationRefs.map((ref, i) => (
            <p key={i}>
              Copy verification · {ref.kind} · {ref.digest}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
