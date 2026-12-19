import { useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { mixedTeamTimeoutsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { MixedTeamTimeoutDto } from '@/shared/ipc/contracts';

/** A timeout request as the Jury entered it; `afterShot` is null until both team Lanes show the same shot count. */
export interface MixedTeamTimeoutRequest {
  readonly requestingTeamId: string;
  readonly courtesyTeamIds: ReadonlySet<string>;
  readonly requestedByRole: 'COACH' | 'ATHLETE';
  readonly requestedByName: string;
  readonly afterShot: number | null;
  readonly officialName: string;
  readonly statement: string;
}

/** The Jury official and the audit statement that close a timeout. */
export interface MixedTeamTimeoutSignature {
  readonly officialName: string;
  readonly statement: string;
}

const noSessions: readonly MixedTeamTimeoutDto[] = [];

/**
 * Owns the Mixed Team timeouts of one competition: the sessions, read when the panel opens, on `load` and after each
 * command, the running timeout with its remaining seconds (ticking four times a second), and the start and close
 * commands. A read clears the error when it starts and shows its failure.
 */
export function useMixedTeamTimeouts(competitionId: string) {
  const [now, setNow] = useState(Date.now());
  const { busy, error, setError, run } = useAsyncAction();
  const query = useScopedQuery<MixedTeamTimeoutDto[]>(competitionId, {
    fetch: async () => unwrap(await mixedTeamTimeoutsService.list({ competitionId })),
    setError,
  });
  const sessions = query.data ?? noSessions;
  const load = query.reload;
  const active = sessions.find((session) => session.active && Date.parse(session.expiresAt) > now) ?? null;
  const remainingSeconds = active ? Math.max(0, Math.ceil((Date.parse(active.expiresAt) - now) / 1000)) : 0;

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [active?.id]);

  const start = async ({
    requestingTeamId,
    courtesyTeamIds,
    requestedByRole,
    requestedByName,
    afterShot,
    officialName,
    statement,
  }: MixedTeamTimeoutRequest) => {
    if (afterShot === null) return;
    await run(async () => {
      const response = await mixedTeamTimeoutsService.start({
        competitionId,
        requestingTeamId,
        courtesyTeamIds: [...courtesyTeamIds].filter((teamId) => teamId !== requestingTeamId),
        requestedByRole,
        requestedByName: requestedByName.trim(),
        afterShot,
        officialName: officialName.trim(),
        statement: statement.trim(),
      });
      unwrap(response);
      setNow(Date.now());
      await load();
    });
  };

  const close = (session: MixedTeamTimeoutDto, { officialName, statement }: MixedTeamTimeoutSignature) =>
    run(async () => {
      const response = await mixedTeamTimeoutsService.close({
        timeoutId: session.id,
        officialName: officialName.trim(),
        statement: statement.trim(),
      });
      unwrap(response);
      await load();
    });

  return { sessions, active, remainingSeconds, busy, error, load, start, close };
}
