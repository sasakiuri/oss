// SPDX-License-Identifier: Apache-2.0
import type { BallotHearing, IndividualDetail } from '@/shared/ipc/contracts/ballotDesk.contract';
import { WithdrawalDetails } from '../shared/desk/WithdrawalDetails';

export function HearingRecord({ detail }: { detail: BallotHearing | IndividualDetail }) {
  const panel = 'hearing' in detail ? detail.hearing : null;
  const view = 'review' in detail ? detail.review : detail.hearing;
  const { filing } = detail;
  const sources = [
    ...filing.evidenceRefs,
    ...[filing.received, filing.reportedTime, filing.incidentTime].flatMap((time) => time?.evidenceRefs ?? []),
  ];
  const attachments = [...new Map(sources.map((ref) => [ref.kind + ref.digest, ref])).values()];
  return (
    <>
      <h2 className="font-semibold">{panel ? 'Panel hearing' : 'Individual decision'}</h2>
      <p>
        Case {view.caseId} · {detail.filing.caseKind} · Current revision {detail.filing.caseRevision}
      </p>
      <p>
        Receipt {detail.filing.receiptNumber} · {detail.filing.facts}
      </p>
      <p>
        Scope · {detail.filing.scope.coverage}
        {(['eventIds', 'roundIds', 'attemptIds', 'cellIds'] as const).map((key) =>
          detail.filing.scope[key].length ? (
            <span key={key}>
              {' '}
              · {key} {detail.filing.scope[key].join(', ')}
            </span>
          ) : null,
        )}
      </p>
      <h3 className="font-semibold">Proposal {view.proposalId}</h3>
      {filing.reconsideration && (
        <p className="break-all">
          Reconsidering decision {filing.reconsideration.previousDecisionId} · Revision{' '}
          {filing.reconsideration.previousDecisionRevision} · Authorized by decision{' '}
          {filing.reconsideration.authorizationDecisionId}
        </p>
      )}
      <p>Findings · {detail.proposal.findings}</p>
      <p>Reasoning · {detail.proposal.reasoning}</p>
      {detail.proposal.publicExtract && (
        <section aria-label="Public decision extract" className="space-y-1">
          <h3 className="font-semibold">Wording for public release · {detail.proposal.publicExtract.reference}</h3>
          <p>Outcome · {detail.proposal.publicExtract.outcome}</p>
          <p>Public reasons · {detail.proposal.publicExtract.reasons}</p>
          <p>Review instructions · {detail.proposal.publicExtract.reviewInstructions}</p>
        </section>
      )}
      {detail.proposal.effects.map((effect) =>
        effect.kind === 'REFERRAL_ONLY' ? (
          <p key={effect.effectId}>Referral to {effect.payload.externalAuthorityName}</p>
        ) : effect.kind === 'SET_ADMISSIBILITY' ? (
          <p key={effect.effectId}>
            Rule the ordinary appeal against decision {filing.appealedDecisionId} inadmissible.
          </p>
        ) : effect.kind === 'AUTHORIZE_RECONSIDERATION' ? (
          <p key={effect.effectId} className="break-all">
            Authorize reconsideration of decision {effect.payload.decisionId} · Case {effect.target.targetId} · Case
            revision {effect.target.expectedRevision} · Permitted scope {effect.payload.permittedScopeDigest}
          </p>
        ) : effect.kind === 'SET_ENTRY_STATUS' ? (
          <div className="break-all" key={effect.effectId}>
            <p>
              Entry {effect.target.targetId} · Set status to {effect.payload.status}
            </p>
            <p>
              Owner {effect.target.ownerNodeId} · Epoch {effect.target.ownerEpoch} · Source revision{' '}
              {effect.target.expectedRevision}
            </p>
          </div>
        ) : (
          <div key={effect.effectId}>
            <p>Manual outcome · {effect.payload.description}</p>
            <p>The designated official must reconcile this outcome with the source records.</p>
            {effect.payload.acceptedWithdrawal && <WithdrawalDetails withdrawal={effect.payload.acceptedWithdrawal} />}
            {effect.payload.evidenceRefs.map((source) => (
              <p className="break-all" key={source.kind + source.digest}>
                Outcome evidence · {source.kind} · {source.digest}
              </p>
            ))}
          </div>
        ),
      )}
      <p>Rule references · {detail.proposal.ruleRefs.map((ref) => ref.edition + ' ' + ref.clause).join(', ')}</p>
      <div className="space-y-1 break-all text-sm">
        <p>Proposal digest {view.proposalDigest}</p>
        {panel && (
          <p>
            Panel {panel.panelId} · Revision {panel.panelRevision}
          </p>
        )}
        <p>
          Evidence cut {detail.evidence.cutId} · Case revision {detail.evidence.caseRevision}
        </p>
        {attachments.map((ref) => (
          <p key={ref.kind + ref.digest}>
            Filed evidence · {ref.kind} · {ref.digest}
          </p>
        ))}
        <p>Evidence digest {view.evidenceCutDigest}</p>
        <p>Evidence IDs · {detail.evidence.evidenceIds.join(', ') || 'None'}</p>
        <p>Party submission IDs · {detail.evidence.partySubmissionIds.join(', ') || 'None'}</p>
        <p>Consultation IDs · {detail.evidence.consultationIds.join(', ') || 'None'}</p>
        {panel?.viewer.attendance && (
          <div>
            <p>
              Attendance on panel revision {panel.viewer.attendance.panelRevision} ·{' '}
              {panel.viewer.attendance.presentCount} recorded present
            </p>
            <p>
              {panel.viewer.attendance.recordedPresent
                ? 'You are recorded present on this panel.'
                : 'Your attendance has not been recorded on this panel.'}
            </p>
            {panel.viewer.attendance.recused && <p>You are recorded as recused on this panel.</p>}
          </div>
        )}
        {panel && <p>Ballot revision {panel.ballotRevision}</p>}
      </div>
    </>
  );
}
