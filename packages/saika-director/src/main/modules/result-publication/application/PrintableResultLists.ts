import type { PrintableResultListDto, RankedResultDto } from '@/shared/ipc/contracts';

import type { IResultBoardPublication } from './ResultBoardSnapshotService';
import type { IResultListStateReader } from './ResultPublicationPorts';

/** The ranked Qualification results of an event or of one of its relays. */
export interface IPrintableResultRows {
  getByEvent(eventId: string): RankedResultDto[];
  getByRelay(eventId: string, relayNumber: number): RankedResultDto[];
}

/** Runs a synchronous read in one database read transaction. */
type ReadTransaction = <T>(read: () => T) => T;

/**
 * The Qualification result list a results list prints: the ranked results of the event or relay and the
 * certification beneath them (publication status and RTS approval), read in one transaction with the current
 * result list, so both describe the same revision.
 */
export class PrintableResultLists {
  constructor(
    private readonly states: IResultListStateReader,
    private readonly publication: IResultBoardPublication,
    private readonly rows: IPrintableResultRows,
    private readonly readTransaction: ReadTransaction,
  ) {}

  read(eventId: string, relayNumber?: number): PrintableResultListDto {
    return this.readTransaction(() => {
      const { verification, readiness } = this.states.read(eventId, 'QUALIFICATION');
      const publication = this.publication.statusWith(eventId, 'QUALIFICATION', readiness);
      const results =
        relayNumber === undefined ? this.rows.getByEvent(eventId) : this.rows.getByRelay(eventId, relayNumber);
      return {
        results,
        certification: {
          status: publication.status,
          postedAt: publication.postedAt?.toISOString() ?? null,
          protestEndsAt: publication.protestEndsAt?.toISOString() ?? null,
          approvalOfficialName: verification.currentApproval?.officialName ?? null,
          publicationCurrent: publication.publicationCurrent,
          ...(publication.referenceOnly && { referenceOnly: true as const }),
          protestPending: publication.openProtestReferences.length > 0,
        },
      };
    });
  }
}
