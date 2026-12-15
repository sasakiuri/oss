import { FILED_RESULT_UNIT_ISSUE } from '@/main/modules/results';
import type { ResultVerificationStatusDto, ResultScope } from '@/shared/ipc/contracts';

import { toPublicationRow } from '../application/ResultBoardSnapshotService';
import type {
  IResultListStateReader,
  IResultPublicationReadiness,
  ResultListState,
  ResultPublicationReadiness,
} from '../application/ResultPublicationPorts';

export interface ResultVerificationStatusReader {
  getStatus(eventId: string, resultScope: ResultScope): Promise<ResultVerificationStatusDto>;
}

/** Scope-neutral adapter from RTS verification to the publication port. */
export class VerifiedResultPublicationReadiness implements IResultPublicationReadiness, IResultListStateReader {
  constructor(
    private readonly verification: ResultVerificationStatusReader,
    private readonly profileIssue: (eventId: string, scope: ResultScope) => string | null,
  ) {}

  async getCurrent(eventId: string, resultScope: ResultScope): Promise<ResultPublicationReadiness> {
    return (await this.read(eventId, resultScope)).readiness;
  }

  /** Reads the verification once and derives the readiness, before operational holds, from it. */
  async read(eventId: string, resultScope: ResultScope): Promise<ResultListState> {
    const status = await this.verification.getStatus(eventId, resultScope);
    if (status.resultScope !== resultScope) throw new Error('Verification status returned another result scope');
    return { verification: status, readiness: this.fromStatus(eventId, resultScope, status) };
  }

  private fromStatus(
    eventId: string,
    resultScope: ResultScope,
    status: ResultVerificationStatusDto,
  ): ResultPublicationReadiness {
    const profileIssue = this.profileIssue(eventId, resultScope);
    const unitHolds = status.results
      .filter((row) => row.projectionIssues.includes(FILED_RESULT_UNIT_ISSUE))
      .map((row) => `${row.playerName}: ${FILED_RESULT_UNIT_ISSUE}`);
    return {
      supported: profileIssue === null,
      resultCount: status.results.length,
      rows: status.results.map(toPublicationRow),
      snapshotRevision: status.snapshotRevision,
      approvalId: status.currentApproval?.id ?? null,
      approvalSnapshotRevision: status.currentApproval?.snapshotRevision ?? null,
      ...(unitHolds.length ? { preliminaryHolds: unitHolds } : {}),
      verificationIssues: [...new Set([...(profileIssue ? [profileIssue] : []), ...status.issues, ...unitHolds])],
    };
  }
}
