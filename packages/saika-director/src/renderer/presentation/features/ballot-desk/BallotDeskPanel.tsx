// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from 'react';
import { ballotDeskService } from '@/renderer/services';
import { errorMessage, unwrap, unwrapData } from '@/renderer/services/serviceError';
import type {
  BallotChoice,
  BallotHearing,
  BallotSession,
  BallotSummary,
} from '@/shared/ipc/contracts/ballotDesk.contract';
import { Button } from '../shared/common/Button';
import { DeskSessionWarning } from '../shared/common/DeskSessionWarning';
import { InlineError } from '../shared/common/InlineError';
import { IndividualDecisions } from './IndividualDecisions';
import { HearingRecord } from './HearingRecord';
import { CaseProcedures } from './CaseProcedures';
import { PageHeader } from '../shared/layout/PageHeader';

const choiceNames = { YES: 'Yes', NO: 'No', ABSTAIN: 'Abstain' } as const;
const choices = ['YES', 'NO', 'ABSTAIN'] as const;
const deskClass = 'space-y-3 border-t border-vscode-border pt-4';
/** A new command for the Node; sending the same identity again repeats that command instead of adding one. */
const commandIdentity = () => ({
  commandId: crypto.randomUUID(),
  expiresAt: new Date(Date.now() + 60000).toISOString(),
});

export function BallotDeskPanel({ onBack }: { onBack: () => void }) {
  const [session, setSession] = useState<BallotSession | null>(null);
  const [items, setItems] = useState<BallotSummary[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [detail, setDetail] = useState<BallotHearing | null>(null);
  const [choice, setChoice] = useState<BallotChoice | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const clear = useCallback(() => {
    generation.current++;
    setSession(null);
    setItems([]);
    setNext(null);
    setDetail(null);
    setChoice(null);
    setConfirmClose(false);
    setReason('');
    setBusy(false);
    setError(null);
  }, []);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) clear();
    };
    window.addEventListener('saika-operator-session-change', clear);
    document.addEventListener('visibilitychange', hide);
    return () => {
      generation.current++;
      window.removeEventListener('saika-operator-session-change', clear);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [clear]);
  useEffect(() => {
    if (!session) return;
    const timeout = window.setTimeout(
      () => {
        clear();
        setError('Your session expired. Sign in and reconnect.');
      },
      Math.max(0, Date.parse(session.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [session, clear]);
  async function run(action: (current: () => boolean) => Promise<void>) {
    const sequence = ++generation.current;
    const current = () => sequence === generation.current;
    setBusy(true);
    setError(null);
    try {
      await action(current);
    } catch (e) {
      if (current()) {
        clear();
        setError(
          errorMessage(e, 'The ballot desk is unavailable.') + ' Reconnect to check the recorded vote or closure.',
        );
      }
    } finally {
      if (current()) setBusy(false);
    }
  }
  const connect = () => {
    clear();
    return run(async (current) => {
      const active = unwrap(await ballotDeskService.connect());
      const page = unwrap(await ballotDeskService.list({ context: active.context, after: null }));
      if (current()) {
        setSession(active);
        setItems(page.items);
        setNext(page.next);
      }
    });
  };
  async function select(active: BallotSession, proposalId: string, current: () => boolean) {
    const result = unwrap(await ballotDeskService.get({ context: active.context, proposalId }));
    if (!current()) return;
    setDetail(result);
    setChoice(null);
    setConfirmClose(false);
    setReason('');
    setItems((old) =>
      old.map((row) => (row.proposalId === proposalId ? { ...row, closedCutId: result.hearing.closedCutId } : row)),
    );
  }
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
          <Button disabled={busy} onClick={() => void connect()}>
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
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void connect()}>
              Refresh hearings
            </Button>
            <CaseProcedures session={session} />
            <IndividualDecisions session={session} />
            <section className={deskClass}>
              <h2 className="font-semibold">Assigned hearings</h2>
              {!items.length && <p>No hearings are visible for this account.</p>}
              <ul className="space-y-2">
                {items.map((row) => (
                  <li key={row.proposalId}>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      aria-label={'Open hearing ' + row.proposalId}
                      onClick={() => {
                        setDetail(null);
                        setChoice(null);
                        void run((current) => select(session, row.proposalId, current));
                      }}
                    >
                      Case {row.caseId} · Proposal {row.proposalId} · {row.closedCutId ? 'Closed' : 'Open'}
                    </Button>
                  </li>
                ))}
              </ul>
              {next && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(async (current) => {
                      const page = unwrap(await ballotDeskService.list({ context: session.context, after: next }));
                      if (current()) {
                        setItems((old) => [
                          ...old,
                          ...page.items.filter((row) => !old.some((prev) => prev.proposalId === row.proposalId)),
                        ]);
                        setNext(page.next);
                      }
                    })
                  }
                >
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
                          onClick={() =>
                            void run(async (current) => {
                              if (!choice) return;
                              unwrapData(
                                await ballotDeskService.vote({
                                  context: session.context,
                                  ...commandIdentity(),
                                  ballotId: crypto.randomUUID(),
                                  pins: view,
                                  choice,
                                  replacesBallotId: view.viewer.myBallot?.ballotId ?? null,
                                }),
                                'The vote acknowledgement is unavailable.',
                              );
                              if (current()) await select(session, view.proposalId, current);
                            })
                          }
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
                              onClick={() =>
                                void run(async (current) => {
                                  unwrapData(
                                    await ballotDeskService.close({
                                      context: session.context,
                                      ...commandIdentity(),
                                      pins: view,
                                      ...(view.viewer.requiresOutstandingReason
                                        ? { outstandingReason: reason.trim() }
                                        : {}),
                                    }),
                                    'The closure acknowledgement is unavailable.',
                                  );
                                  if (current()) await select(session, view.proposalId, current);
                                })
                              }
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
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void run((current) => select(session, view.proposalId, current))}
                >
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
