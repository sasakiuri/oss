import { directRead, type ReadTransaction } from './ResultPublicationPorts';
import type { ResultListProjections } from '@/main/modules/results';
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
  ): {
    verification: {
      eventId: string;
      resultScope: Scope;
      snapshotRevision: string;
      results: readonly BoardRow[];
    };
    readiness: ResultPublicationReadiness;
    projections: Pick<ResultListProjections, 'display'>;
  };
}
export interface IResultBoardPublication {
  statusWith(
    eventId: string,
    scope: Scope,
    readiness: ResultPublicationReadiness,
  ): {
    eventId: string;
    resultScope: Scope;
    publicationCurrent: boolean;
    referenceOnly?: true;
    openProtestReferences: readonly string[];
    status: 'DRAFT' | 'PRELIMINARY' | 'DEADLINE_REVIEW' | 'PROTEST_PENDING' | 'PROTEST_CLOSED' | 'OFFICIAL';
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
    declarationCurrent: boolean;
    referenceOnly?: true;
    declaration: { declaredAt: string } | null;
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
    private readonly readTransaction: ReadTransaction = directRead,
  ) {}

  getSnapshot(eventId: string, scope: Scope): ResultBoardSnapshotDto {
    return this.read(eventId, scope).board;
  }
  read(eventId: string, scope: Scope) {
    return this.readTransaction(() => this.snapshot(eventId, scope));
  }

  private snapshot(eventId: string, scope: Scope) {
    const { verification: current, readiness, projections } = this.source.read(eventId, scope);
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
    // The publication and the declaration judge their currency against this read (`officialListState`).
    let state: ResultBoardSnapshotDto['state'] = 'DRAFT';
    let postedAt: string | null = null;
    let protestEndsAt: string | null = null;
    if (qualification && qualification.status !== 'DRAFT') {
      state = qualification.publicationCurrent ? qualification.status : 'REVIEW_REQUIRED';
      if (state !== 'REVIEW_REQUIRED') {
        postedAt = qualification.postedAt?.toISOString() ?? null;
        protestEndsAt = qualification.protestEndsAt?.toISOString() ?? null;
      }
    } else if (final?.declaration) {
      state = final.declarationCurrent ? 'FINAL' : 'REVIEW_REQUIRED';
      if (state === 'FINAL') postedAt = final.declaration.declaredAt;
    }
    const board: ResultBoardSnapshotDto = {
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
    return { board, display: projections.display };
  }
}
