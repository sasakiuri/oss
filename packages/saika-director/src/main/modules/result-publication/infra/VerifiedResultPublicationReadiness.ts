import { FILED_RESULT_UNIT_ISSUE } from '@/main/modules/results';
import type { ResultVerificationStatusDto, ResultScope } from '@/shared/ipc/contracts';

import { toPublicationRow } from '../application/ResultBoardSnapshotService';
import type {
  IVerifiedResultListReader,
  ResultPublicationReadiness,
  VerifiedResultList,
} from '../application/ResultPublicationPorts';

export interface ResultVerificationStatusReader {
  read(eventId: string, resultScope: ResultScope): Pick<VerifiedResultList, 'verification' | 'projections'>;
}

/** Scope-neutral adapter from RTS verification to the publication port. */
export class VerifiedResultPublicationReadiness implements IVerifiedResultListReader {
  constructor(
    private readonly verification: ResultVerificationStatusReader,
    private readonly profileIssue: (eventId: string, scope: ResultScope) => string | null,
  ) {}

  /** Reads the verification once and derives the readiness, before operational holds, from it. */
  read(eventId: string, resultScope: ResultScope): VerifiedResultList {
    const { verification: status, projections } = this.verification.read(eventId, resultScope);
    if (status.resultScope !== resultScope) throw new Error('Verification status returned another result scope');
    return { verification: status, projections, readiness: this.fromStatus(eventId, resultScope, status) };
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
