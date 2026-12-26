// SPDX-License-Identifier: Apache-2.0
import { Button } from '../shared/common/Button';
import { DeskSessionWarning } from '../shared/common/DeskSessionWarning';
import { InlineError } from '../shared/common/InlineError';
import { IndividualDecisions } from './IndividualDecisions';
import { HearingRecord } from './HearingRecord';
import { CaseProcedures } from './CaseProcedures';
import { PageHeader } from '../shared/layout/PageHeader';
import { useBallotDesk } from './useBallotDesk';

const choiceNames = { YES: 'Yes', NO: 'No', ABSTAIN: 'Abstain' } as const;
const choices = ['YES', 'NO', 'ABSTAIN'] as const;
const deskClass = 'space-y-3 border-t border-vscode-border pt-4';

export function BallotDeskPanel({ onBack }: { onBack: () => void }) {
  const desk = useBallotDesk();
  const {
    session,
    busy,
    error,
    hearings,
    detail,
    choice,
    setChoice,
    confirmClose,
    setConfirmClose,
    reason,
    setReason,
  } = desk;
  const view = detail?.hearing;
  return (
    <div className="min-h-full">
      <PageHeader
        title="Ballot desk"
        actions={
          <Button variant="secondary" onClick={onBack}>
            Championships
          </Button>
        }
      />
      <div className="mx-auto max-w-4xl space-y-5 p-5">
        {error && <InlineError role="alert">{error}</InlineError>}
        {!session ? (
          <Button disabled={busy} onClick={() => void desk.connect()}>
            Connect to ballot desk
          </Button>
        ) : (
          <>
            <section
              className="sticky top-0 z-10 space-y-1 break-words border-b border-vscode-border bg-vscode-bg py-2 text-sm"
              aria-label="Ballot desk connection"
            >
              <p>
                {session.mode} · {session.context.origin}
              </p>
              <p>
                Workspace {session.context.workspaceId} · Meet {session.context.meetId}
              </p>
              <p>
                Voter {session.context.personId} · Account {session.context.principalId}
              </p>
              <DeskSessionWarning expiresAt={session.expiresAt} />
            </section>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void desk.connect()}>
              Refresh hearings
            </Button>
            <CaseProcedures session={session} />
            <IndividualDecisions session={session} />
            <section className={deskClass}>
              <h2 className="font-semibold">Assigned hearings</h2>
              {!hearings.items?.length && <p>No hearings are visible for this account.</p>}
              <ul className="space-y-2">
                {hearings.items?.map((row) => (
                  <li key={row.proposalId}>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      aria-label={'Open hearing ' + row.proposalId}
                      onClick={() => void desk.openHearing(row.proposalId)}
                    >
                      Case {row.caseId} · Proposal {row.proposalId} · {row.closedCutId ? 'Closed' : 'Open'}
                    </Button>
                  </li>
                ))}
              </ul>
              {hearings.next && (
                <Button variant="secondary" disabled={busy} onClick={() => void desk.moreHearings()}>
                  More hearings
                </Button>
              )}
            </section>
            {detail && view && (
              <section className={deskClass} aria-label="Selected hearing">
                <HearingRecord detail={detail} />
                {view.viewer.myBallot && (
                  <p>
                    Your recorded vote · {choiceNames[view.viewer.myBallot.choice]} · {view.viewer.myBallot.ballotId}
                  </p>
                )}
                {view.closedCutId ? (
                  <div className="space-y-1" role="status">
                    <p>Closed ballot cut {view.closedCutId}</p>
                    <p>Sealed ballot IDs · {view.viewer.closedBallotIds.join(', ') || 'None available'}</p>
                  </div>
                ) : (
                  <>
                    {session.mode === 'ACTIVE' && view.viewer.canVote && (
                      <fieldset className="space-y-2" disabled={busy || confirmClose}>
                        <legend className="font-semibold">Your ballot</legend>
                        <div className="flex gap-4">
                          {choices
                            .filter((c) => c !== 'ABSTAIN' || view.viewer.allowAbstain)
                            .map((c) => (
                              <label key={c} className="flex items-center gap-1">
                                <input
                                  type="radio"
                                  name="ballot-choice"
                                  checked={choice === c}
                                  onChange={() => setChoice(c)}
                                />
                                {choiceNames[c]}
                              </label>
                            ))}
                        </div>
                        <Button
                          disabled={!choice || choice === view.viewer.myBallot?.choice || busy}
                          onClick={() => void desk.vote()}
                        >
                          {view.viewer.myBallot ? 'Replace ballot' : 'Cast ballot'}
                        </Button>
                      </fieldset>
                    )}
                    {session.mode === 'ACTIVE' &&
                      view.viewer.canClose &&
                      (!confirmClose ? (
                        <Button variant="secondary" disabled={busy} onClick={() => setConfirmClose(true)}>
                          Close voting
                        </Button>
                      ) : (
                        <div className="space-y-2" aria-label="Confirm voting closure">
                          <p>
                            Close ordinary voting at ballot revision {view.ballotRevision}? This fixes the votes used
                            for this proposal.
                          </p>
                          {view.viewer.requiresOutstandingReason && (
                            <label className="block">
                              Reason for outstanding ballots
                              <input
                                className="block w-full"
                                maxLength={2000}
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                              />
                            </label>
                          )}
                          <div className="flex gap-2">
                            <Button
                              disabled={busy || (view.viewer.requiresOutstandingReason && !reason.trim())}
                              onClick={() => void desk.closeVoting()}
                            >
                              Confirm close voting
                            </Button>
                            <Button variant="secondary" disabled={busy} onClick={() => setConfirmClose(false)}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ))}
                    {(session.mode !== 'ACTIVE' || (!view.viewer.canVote && !view.viewer.canClose)) && (
                      <p>Voting and closure are unavailable for this session at the current revision.</p>
                    )}
                  </>
                )}
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void desk.refreshHearing()}>
                  Refresh hearing
                </Button>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
