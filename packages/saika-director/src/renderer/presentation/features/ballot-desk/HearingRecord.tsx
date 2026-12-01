// SPDX-License-Identifier: MIT
import type { BallotHearing } from '@/shared/ipc/contracts/ballotDesk.contract';
export function HearingRecord({ detail }: { detail: BallotHearing }) {
  const { hearing: view, filing } = detail;
  const sources = [
    ...filing.evidenceRefs,
    ...[filing.received, filing.reportedTime, filing.incidentTime].flatMap((time) => time?.evidenceRefs ?? []),
  ];
  const attachments = [...new Map(sources.map((ref) => [ref.kind + ref.digest, ref])).values()];
  return (
    <>
      {' '}
      <h2 className="font-semibold">Referral hearing</h2>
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
      <p>Findings · {detail.proposal.findings}</p>
      <p>Reasoning · {detail.proposal.reasoning}</p>
      <p>Referral to {detail.proposal.effects.map((effect) => effect.payload.externalAuthorityName).join(', ')}</p>
      <p>Rule references · {detail.proposal.ruleRefs.map((ref) => ref.edition + ' ' + ref.clause).join(', ')}</p>
      <div className="space-y-1 break-all text-sm">
        <p>Proposal digest {view.proposalDigest}</p>
        <p>
          Panel {view.panelId} · Revision {view.panelRevision}
        </p>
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
        <p>Ballot revision {view.ballotRevision}</p>
      </div>
    </>
  );
}
