import { archivedOriginalConflicts } from './archivedOriginalConflicts';
import type {
  ICompetitionShotJournal,
  IFiringWindowJournal,
  IShotObservationEvidenceJournal,
} from '@/main/modules/mqtt';
import type { IReviewSubjectSource } from './ObservationReviewService';
import { sha256Json } from '@/main/domain/sha256Json';

/** Adapts evidence journals without modifying acquisition or creating scoring decisions. */
export class StoredReviewSubjects implements IReviewSubjectSource {
  constructor(
    private readonly observations: IShotObservationEvidenceJournal,
    private readonly windows: IFiringWindowJournal,
    private readonly qualificationSessions: (
      competitionId: string,
    ) => ReadonlyMap<string, ReadonlyMap<string, string | null>>,
    private readonly receipts: ICompetitionShotJournal,
  ) {}
  read(competitionId: string) {
    const entries = this.observations.findByCompetition(competitionId);
    const sessions = entries.some(
      ({ evidence }) => evidence.outcome === 'RECORDED' && evidence.competition?.phase === 'FINISHED',
    )
      ? this.qualificationSessions(competitionId)
      : undefined;
    const observations = entries.flatMap(({ evidence }) => {
      if (evidence.competition?.competitionId !== competitionId) return [];
      const recorded = evidence.outcome === 'RECORDED';
      if (recorded) {
        if (evidence.competition.phase !== 'FINISHED') return [];
        const lane = sessions?.get(evidence.laneId);
        if (evidence.sessionId !== null && (!lane || lane.get(evidence.sessionId))) return [];
      }
      return [
        {
          id: `observation:${evidence.evidenceId}`,
          competitionId,
          laneId: evidence.laneId,
          kind: recorded ? 'UNATTRIBUTED_SESSION' : evidence.outcome,
          occurredAt: evidence.firedAt,
          detail: recorded
            ? 'No verified entrant for this archived session'
            : (evidence.detail ?? 'Review the unscored target observation'),
          evidenceReference: `observation:${evidence.evidenceId}`,
          revision: sha256Json(evidence),
        },
      ];
    });
    const windows = this.windows.findViolationsByCompetition(competitionId).map((value) => ({
      id: `window:${value.id}`,
      competitionId,
      laneId: value.laneId,
      kind: value.kind,
      occurredAt: value.firedAt.toISOString(),
      detail: `${value.ruleReference}: ${value.reviewGuidance}`,
      evidenceReference: `window:${value.id}`,
      revision: sha256Json(value),
    }));
    const conflicts = archivedOriginalConflicts(this.receipts.findByCompetition(competitionId));
    const pending = this.observations.findPending(competitionId);
    const originals = pending.map((input) => ({
      id: input.id,
      competitionId,
      laneId: input.laneId,
      kind: 'UNINTERPRETED_ORIGINAL',
      occurredAt: input.observedAt,
      revision: input.digest,
      evidenceReference: input.id,
      detail:
        input.reason === 'UNKNOWN_FORMAT'
          ? 'Original retained. Its document format is unsupported.'
          : 'Original retained. Its contents could not be interpreted.',
    }));
    return {
      pending,
      subjects: [...observations, ...windows, ...originals, ...conflicts.map((c) => c.subject)].sort(
        (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id),
      ),
    };
  }
}
