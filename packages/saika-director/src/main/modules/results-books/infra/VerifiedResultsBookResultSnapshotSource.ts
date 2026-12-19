import type { IResultListStateReader } from '@/main/modules/result-publication';
import type { ResultScope } from '@/shared/ipc/contracts';

import type { IResultsBookResultSnapshotSource, ResultsBookResultSnapshot } from '../domain/ResultsBookModels';

/**
 * Adapts the live, decision-aware result projection to Results Book data, with the revision that was actually
 * published as Official or declared final and whether result-publication still judges it current.
 */
export class VerifiedResultsBookResultSnapshotSource implements IResultsBookResultSnapshotSource {
  constructor(private readonly states: IResultListStateReader) {}

  load(eventId: string, resultScope: ResultScope): ResultsBookResultSnapshot {
    // The readiness and the Official state derive from this verification, so all describe one revision.
    const { verification: status, readiness, official, projections } = this.states.read(eventId, resultScope);
    if (status.eventId !== eventId || status.resultScope !== resultScope) {
      throw new Error('Result verification returned another event or result scope');
    }
    const publicationIssues = [...readiness.verificationIssues];
    if (official.revision !== null && !official.approvalCurrent) {
      publicationIssues.push('The current RTS approval no longer matches the Official result workflow');
    }
    return {
      eventId,
      resultScope,
      snapshotRevision: status.snapshotRevision,
      qualification: projections.qualification,
      officialPublicationRevision: official.revision,
      officialCurrent: official.current,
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
