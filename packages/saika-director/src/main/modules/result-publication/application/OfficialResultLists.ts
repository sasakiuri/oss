import type { ResultScope } from '@/shared/ipc/contracts';

import type { IFinalResultDeclarationRepository } from '../domain/IFinalResultDeclarationRepository';
import type { IResultPublicationRepository } from '../domain/IResultPublicationRepository';
import type { OfficialListState, ResultPublicationReadiness } from './ResultPublicationPorts';

/** The result-list revision and RTS approval that an Official publication or a Final declaration recorded. */
export interface OfficialRecord {
  readonly snapshotRevision: string;
  readonly approvalId: string;
}

const NOT_OFFICIAL: OfficialListState = Object.freeze({ revision: null, approvalCurrent: false, current: false });

/**
 * The one rule for whether the recorded Official list is still the current one: the same revision, under the
 * approval it recorded, which still covers that revision, with no verification issue or hold.
 */
export function officialListState(
  record: OfficialRecord | null,
  readiness: ResultPublicationReadiness,
): OfficialListState {
  if (!record) return NOT_OFFICIAL;
  const approvalCurrent = record.approvalId === readiness.approvalId;
  return {
    revision: record.snapshotRevision,
    approvalCurrent,
    current:
      approvalCurrent &&
      record.snapshotRevision === readiness.snapshotRevision &&
      readiness.approvalSnapshotRevision === readiness.snapshotRevision &&
      readiness.supported &&
      readiness.resultCount > 0 &&
      !readiness.preliminaryHolds?.length &&
      readiness.verificationIssues.length === 0,
  };
}

/** Reads what the publication journal and the Final declarations recorded as Official, for other modules. */
export class OfficialResultLists {
  constructor(
    private readonly publications: Pick<IResultPublicationRepository, 'findByEvent'>,
    private readonly declarations: Pick<IFinalResultDeclarationRepository, 'findByEvent'>,
  ) {}

  /** A Qualification list is Official by its last Official publication, a Final list by its declaration. */
  recorded(eventId: string, resultScope: ResultScope): OfficialRecord | null {
    if (resultScope === 'FINAL') {
      const declaration = this.declarations.findByEvent(eventId);
      return declaration
        ? { snapshotRevision: declaration.snapshotRevision, approvalId: declaration.approvalId }
        : null;
    }
    const publication = this.officialPublications(eventId, resultScope).at(-1);
    return publication ? { snapshotRevision: publication.snapshotRevision, approvalId: publication.approvalId } : null;
  }

  /**
   * Whether the event's results of the scope were ever officially published or, for a Final, declared. A Final
   * journal entry published before Finals were declared still counts.
   */
  isOfficial(eventId: string, resultScope: ResultScope): boolean {
    return (
      this.officialPublications(eventId, resultScope).length > 0 ||
      (resultScope === 'FINAL' && this.declarations.findByEvent(eventId) !== null)
    );
  }

  private officialPublications(eventId: string, resultScope: ResultScope) {
    return this.publications.findByEvent(eventId, resultScope).filter((entry) => entry.type === 'OFFICIAL_PUBLISHED');
  }
}
