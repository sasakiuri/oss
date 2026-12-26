// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { ballotDeskService } from '@/renderer/services';
import { errorMessage, unwrap, unwrapData } from '@/renderer/services/serviceError';
import type {
  BallotChoice,
  BallotHearing,
  BallotSession,
  BallotSummary,
} from '@/shared/ipc/contracts/ballotDesk.contract';
import { deskCommandIdentity } from '../shared/desk/deskCommand';
import { useCursorPages } from '../shared/desk/useCursorPages';
import { useDeskSession } from '../shared/desk/useDeskSession';

/**
 * The ballot desk: its connection, the assigned hearings, the selected hearing and the official's ballot draft for it.
 * Ballots stay secret: everything is forgotten when the connection ends, the window is hidden or a request fails.
 */
export function useBallotDesk() {
  const hearings = useCursorPages<BallotSummary>((row) => row.proposalId);
  const [detail, setDetail] = useState<BallotHearing | null>(null);
  const [choice, setChoice] = useState<BallotChoice | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [reason, setReason] = useState('');
  const desk = useDeskSession<BallotSession>({
    expiredMessage: 'Your session expired. Sign in and reconnect.',
    failureMessage: (caught) =>
      errorMessage(caught, 'The ballot desk is unavailable.') + ' Reconnect to check the recorded vote or closure.',
    onFailure: 'end',
    endWhenHidden: true,
    onEnd: () => {
      hearings.clear();
      setDetail(null);
      setChoice(null);
      setConfirmClose(false);
      setReason('');
    },
  });
  const { session, run } = desk;
  const view = detail?.hearing;

  async function select(active: BallotSession, proposalId: string, current: () => boolean) {
    const result = unwrap(await ballotDeskService.get({ context: active.context, proposalId }));
    if (!current()) return;
    setDetail(result);
    setChoice(null);
    setConfirmClose(false);
    setReason('');
    hearings.update((rows) =>
      rows.map((row) => (row.proposalId === proposalId ? { ...row, closedCutId: result.hearing.closedCutId } : row)),
    );
  }

  return {
    session,
    busy: desk.busy,
    error: desk.error,
    hearings: { items: hearings.items, next: hearings.next },
    detail,
    choice,
    setChoice,
    confirmClose,
    setConfirmClose,
    reason,
    setReason,
    /** Forgets the desk at once and connects again with the window's operator. */
    connect: () => {
      desk.end();
      return run(async (current) => {
        const active = unwrap(await ballotDeskService.connect());
        const page = unwrap(await ballotDeskService.list({ context: active.context, after: null }));
        if (current()) {
          desk.setSession(active);
          hearings.showFirst(page);
        }
      });
    },
    moreHearings: async () => {
      if (!session) return;
      await run(async (current) => {
        const page = unwrap(await ballotDeskService.list({ context: session.context, after: hearings.next }));
        if (current()) hearings.showMore(page);
      });
    },
    openHearing: async (proposalId: string) => {
      if (!session) return;
      setDetail(null);
      setChoice(null);
      await run((current) => select(session, proposalId, current));
    },
    refreshHearing: async () => {
      if (!session || !view) return;
      await run((current) => select(session, view.proposalId, current));
    },
    /** Casts the drafted choice, or replaces the official's recorded ballot with it. */
    vote: async () => {
      if (!session || !view) return;
      await run(async (current) => {
        if (!choice) return;
        unwrapData(
          await ballotDeskService.vote({
            context: session.context,
            ...deskCommandIdentity(),
            ballotId: crypto.randomUUID(),
            pins: view,
            choice,
            replacesBallotId: view.viewer.myBallot?.ballotId ?? null,
          }),
          'The vote acknowledgement is unavailable.',
        );
        if (current()) await select(session, view.proposalId, current);
      });
    },
    /** Closes ordinary voting at the shown ballot revision, with the drafted reason when one is required. */
    closeVoting: async () => {
      if (!session || !view) return;
      await run(async (current) => {
        unwrapData(
          await ballotDeskService.close({
            context: session.context,
            ...deskCommandIdentity(),
            pins: view,
            ...(view.viewer.requiresOutstandingReason ? { outstandingReason: reason.trim() } : {}),
          }),
          'The closure acknowledgement is unavailable.',
        );
        if (current()) await select(session, view.proposalId, current);
      });
    },
  };
}
