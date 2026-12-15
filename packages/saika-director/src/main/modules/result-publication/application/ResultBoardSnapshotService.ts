import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';

import type { ResultPublicationReadiness } from './ResultPublicationPorts';

type Scope = ResultBoardSnapshotDto['resultScope'];
type BoardRow = ResultBoardSnapshotDto['results'][number];

export function toPublicationRow({
  resultId,
  rank,
  entryStatus,
  playerName,
  affiliation,
  totalScore,
  classificationCode,
}: BoardRow): BoardRow {
  return { resultId, rank, entryStatus, playerName, affiliation, totalScore, classificationCode };
}

/** The result list the board shows: its verification and the readiness derived from that same read. */
export interface IResultBoardSource {
  read(
    eventId: string,
    scope: Scope,
  ): Promise<{
    verification: {
      eventId: string;
      resultScope: Scope;
      snapshotRevision: string;
      currentApproval: { id: string } | null;
      readyForApproval: boolean;
      results: readonly BoardRow[];
    };
    readiness: ResultPublicationReadiness;
  }>;
}
export interface IResultBoardPublication {
  statusWith(
    eventId: string,
    scope: Scope,
    readiness: ResultPublicationReadiness,
  ): {
    eventId: string;
    resultScope: Scope;
    currentSnapshotRevision: string | null;
    publicationCurrent: boolean;
    referenceOnly?: true;
    openProtestReferences: readonly string[];
    status: 'DRAFT' | 'PRELIMINARY' | 'DEADLINE_REVIEW' | 'PROTEST_PENDING' | 'PROTEST_CLOSED' | 'OFFICIAL';
    approvalId: string | null;
    postedAt: Date | null;
    protestEndsAt: Date | null;
  };
}
export interface IResultBoardDeclaration {
  statusWith(
    eventId: string,
    readiness: ResultPublicationReadiness,
  ): {
    eventId: string;
    currentSnapshotRevision: string | null;
    declarationCurrent: boolean;
    referenceOnly?: true;
    declaration: { approvalId: string; declaredAt: string } | null;
  };
}

/**
 * A read-only projection. The rows and their publication label come from one read of the result list, so they
 * always describe the same snapshot.
 */
export class ResultBoardSnapshotService {
  constructor(
    private readonly source: IResultBoardSource,
    private readonly publication: IResultBoardPublication,
    private readonly declaration: IResultBoardDeclaration,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getSnapshot(eventId: string, scope: Scope): Promise<ResultBoardSnapshotDto> {
    const { verification: current, readiness } = await this.source.read(eventId, scope);
    if (current.eventId !== eventId || current.resultScope !== scope) {
      throw new Error('The board source returned another event or result scope');
    }
    const qualification = scope === 'QUALIFICATION' ? this.publication.statusWith(eventId, scope, readiness) : null;
    const final = scope === 'FINAL' ? this.declaration.statusWith(eventId, readiness) : null;
    if (
      (qualification && (qualification.eventId !== eventId || qualification.resultScope !== scope)) ||
      (final && final.eventId !== eventId)
    ) {
      throw new Error('The board source returned another event or result scope');
    }
    const publishedRevision = qualification?.currentSnapshotRevision ?? final?.currentSnapshotRevision;
    let state: ResultBoardSnapshotDto['state'] = 'DRAFT';
    let postedAt: string | null = null;
    let protestEndsAt: string | null = null;
    if (qualification && qualification.status !== 'DRAFT') {
      const approvalCurrent =
        qualification.status !== 'OFFICIAL' ||
        (current.readyForApproval && qualification.approvalId === current.currentApproval?.id);
      state =
        qualification.publicationCurrent && publishedRevision === current.snapshotRevision && approvalCurrent
          ? qualification.status
          : 'REVIEW_REQUIRED';
      if (state !== 'REVIEW_REQUIRED') {
        postedAt = qualification.postedAt?.toISOString() ?? null;
        protestEndsAt = qualification.protestEndsAt?.toISOString() ?? null;
      }
    } else if (final?.declaration) {
      state =
        final.declarationCurrent &&
        current.readyForApproval &&
        publishedRevision === current.snapshotRevision &&
        final.declaration.approvalId === current.currentApproval?.id
          ? 'FINAL'
          : 'REVIEW_REQUIRED';
      if (state === 'FINAL') postedAt = final.declaration.declaredAt;
    }
    return {
      eventId,
      resultScope: scope,
      snapshotRevision: current.snapshotRevision,
      checkedAt: this.now().toISOString(),
      ...((qualification?.referenceOnly || final?.referenceOnly) && { referenceOnly: true as const }),
      ...((state === 'DEADLINE_REVIEW' || state === 'PROTEST_PENDING') && qualification?.openProtestReferences.length
        ? { protestPending: true as const }
        : {}),
      state,
      postedAt,
      protestEndsAt,
      results: current.results.map(toPublicationRow),
    };
  }
}
