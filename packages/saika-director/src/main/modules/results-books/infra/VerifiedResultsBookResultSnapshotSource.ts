import type { IResultListStateReader } from '@/main/modules/result-publication';
import type { ResultScope } from '@/shared/ipc/contracts';

import type {
  IResultsBookOfficialRevisionSource,
  IResultsBookResultSnapshotSource,
  ResultsBookResultSnapshot,
} from '../domain/ResultsBookModels';

/**
 * Adapts the live, decision-aware result projection to Results Book data and
 * records the immutable revision that was actually published as Official.
 */
export class VerifiedResultsBookResultSnapshotSource implements IResultsBookResultSnapshotSource {
  constructor(
    private readonly states: IResultListStateReader,
    private readonly officialRevisions: IResultsBookOfficialRevisionSource,
  ) {}

  load(eventId: string, resultScope: ResultScope): ResultsBookResultSnapshot {
    // The readiness derives from this verification, so both describe one revision of the list.
    const { verification: status, readiness } = this.states.read(eventId, resultScope);
    if (status.eventId !== eventId || status.resultScope !== resultScope) {
      throw new Error('Result verification returned another event or result scope');
    }
    const official = this.officialRevisions.findOfficial(eventId, resultScope);
    const publicationIssues = [...readiness.verificationIssues];
    if (official && official.approvalId !== readiness.approvalId) {
      publicationIssues.push('The current RTS approval no longer matches the Official result workflow');
    }
    return {
      eventId,
      resultScope,
      snapshotRevision: status.snapshotRevision,
      officialPublicationRevision: official?.snapshotRevision ?? null,
      publicationIssues: [...new Set(publicationIssues)],
      results: status.results.map((result) => ({
        resultId: result.resultId,
        participantId: result.participantId,
        subjectKind: result.subjectKind,
        rank: result.rank,
        playerName: result.playerName,
        affiliation: result.affiliation,
        totalScore: result.totalScore,
        classificationCode: result.classificationCode,
        status: result.status,
      })),
    };
  }
}
