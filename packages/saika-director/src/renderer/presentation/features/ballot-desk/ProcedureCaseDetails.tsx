// SPDX-License-Identifier: Apache-2.0
import type { ReactNode } from 'react';

import type { ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';

import { Button } from '../shared/common/Button';
import { ReceiptDetails } from '../shared/desk/ReceiptDetails';
import { WithdrawalDetails } from '../shared/desk/WithdrawalDetails';
import { AppealNoticeReview } from './AppealNoticeReview';

/**
 * What the desk knows about the shown case: the receipt, the issued decision and its service, a referral to save,
 * the appeal procedure, a temporary copy collection point and the application of the decision's effects.
 */
export function ProcedureCaseDetails({
  record,
  busy,
  onSaveReferral,
  onOpenNotice,
}: {
  record: ProcedureView;
  busy: boolean;
  onSaveReferral: () => void;
  onOpenNotice: (noticeId: string) => void;
}) {
  const available = record.deskActions;
  return (
    <>
      <ReceiptDetails record={record} />
      {record.decisionHeadId && (
        <>
          <p>Issued decision · {record.decisionHeadId}</p>
          <p>Decision service · {available.noticeState?.replaceAll('_', ' ').toLowerCase() ?? 'unrecorded'}</p>
        </>
      )}
      {record.referral?.evidenceRefs && (
        <Button disabled={busy} onClick={onSaveReferral}>
          Save referral for {record.referral.authorityName}
        </Button>
      )}
      <p>Case revision {record.caseRevision}</p>
      {available.acceptedWithdrawal && <WithdrawalDetails withdrawal={available.acceptedWithdrawal} />}
      {available.appealMeritsHandoff && <p>Admission decision · {available.appealMeritsHandoff.admissionDecisionId}</p>}
      {available.rehearingOrder && (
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
      {available.latestTranslationCorrectionId && (
        <section aria-label="Translation correction">
          <p>Corrected translation · Entry {available.latestTranslationCorrectionId}</p>
          <p>
            Check the original and available translations for changes to the reasons, what recipients understood, and
            any applicable deadline.
          </p>
        </section>
      )}
      {record.caseKind === 'APPEAL' &&
        (available.appealReview ? (
          <AppealProcedure record={record} appealReview={available.appealReview}>
            <AppealNoticeReview record={record} busy={busy} openNotice={onOpenNotice} />
          </AppealProcedure>
        ) : (
          <p>The original decision and its adopted appeal procedure require review.</p>
        ))}
      {available.officeCopyDelivery ? <OfficeCopyDelivery delivery={available.officeCopyDelivery} /> : null}
      {available.decisionEffectStatus && (
        <p role="status">
          Decision effects ·{' '}
          {available.decisionEffectStatus === 'MANUAL_RECONCILIATION_REQUIRED'
            ? 'Manual reconciliation required'
            : available.decisionEffectStatus.replaceAll('_', ' ').toLowerCase()}
        </p>
      )}
      {available.decisionEffectStatus === 'PARTIALLY_APPLIED' &&
        available.entryApplicationReview &&
        !available.entryApplicationReview.pendingEntryIds.length &&
        !available.entryApplicationReview.changedEntryIds.length && (
          <p>All entries have reported application. Official confirmation is pending.</p>
        )}
      {available.entryApplicationReview?.pendingEntryIds.length ? (
        <p className="break-all">
          Entries awaiting application · {available.entryApplicationReview.pendingEntryIds.join(', ')}
        </p>
      ) : null}
      {available.entryApplicationReview?.changedEntryIds.length ? (
        <p className="break-all">
          Entries revised since application · {available.entryApplicationReview.changedEntryIds.join(', ')}
        </p>
      ) : null}
    </>
  );
}

function AppealProcedure({
  record,
  appealReview,
  children,
}: {
  record: ProcedureView;
  appealReview: NonNullable<ProcedureView['deskActions']['appealReview']>;
  children: ReactNode;
}) {
  return (
    <section aria-label="Appeal procedure" className="space-y-1">
      <p>
        Decision under review {appealReview.decisionId} · Revision {appealReview.decisionRevision}
      </p>
      <p>
        {appealReview.ordinaryAppealAllowed
          ? 'The adopted procedure permits ordinary appeals.'
          : 'The adopted procedure restricts ordinary appeals.'}
      </p>
      <p>
        {appealReview.automaticStay === 'NONE'
          ? 'Automatic stay on filing · None'
          : appealReview.automaticStay === 'RULE_DEFINED_SCOPE'
            ? 'Automatic stay on filing · Scope defined by the issuing rule'
            : 'Check the issuing procedure for an automatic stay on filing.'}
      </p>
      <p>
        {appealReview.standing
          ? 'Eligible claimants under the issuing procedure · ' +
            appealReview.standing.map((category) => category.replaceAll('_', ' ')).join(', ')
          : 'Check the issuing procedure for eligible claimants.'}
      </p>
      {record.representation && (
        <p>Verify the representative’s authority. Claimed relationship · {record.representation.relationship}</p>
      )}
      {appealReview.correctionAuthority ? (
        <p>
          Separate clerical correction authority · {appealReview.correctionAuthority.authorityRoles.join(', ')}
          {' · Policy '}
          {appealReview.correctionAuthority.policyId}
          {' · Revision '}
          {appealReview.correctionAuthority.policyRevision}
        </p>
      ) : appealReview.correctionAuthority === null ? (
        <p>The original appeal procedure names no separate clerical correction authority.</p>
      ) : null}
      <p>Admissibility authority policy · {appealReview.admissibilityAuthorityPolicyId}</p>
      <p>Finality rules · {appealReview.finalityRuleRefs.map((ref) => ref.edition + ' ' + ref.clause).join(', ')}</p>
      {children}
    </section>
  );
}

function OfficeCopyDelivery({
  delivery,
}: {
  delivery: NonNullable<ProcedureView['deskActions']['officeCopyDelivery']>;
}) {
  const { change } = delivery;
  return (
    <section aria-label="Temporary document copy collection point">
      <p>
        Copy collection point · {change.fromDesk} → {change.toDesk}
      </p>
      <p>At last load · {delivery.state.toLowerCase().replaceAll('_', ' ')}</p>
      <p>
        {change.validFrom} to {change.validUntil}
      </p>
      <p>
        {change.ruleRef.edition} · {change.ruleRef.clause}
      </p>
      <p>{change.impact}</p>
      <p>Recheck · {change.recheckCondition}</p>
      {change.correction && (
        <div>
          <p>Correction assigned to {change.correction.responsiblePersonId}</p>
          <p>Due {change.correction.dueAt}</p>
          <p>Work order {change.correction.workOrderCaseId}</p>
        </div>
      )}
      <p className="break-all">Change digest · {change.changeDigest}</p>
    </section>
  );
}
