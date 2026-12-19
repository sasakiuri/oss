import {
  finalRecoveryDecisions,
  finalRecoveryStatus,
  isP25FinalEstReplacement,
  type IFinalRecoveryRepository,
} from '@/main/modules/final-recoveries';
import type { IFinalFiringRepository } from '@/main/modules/final-recovery-firing';
import { type ScoreCorrectionBasis } from '@/main/modules/results';

import type { ScoreCorrectionEvidence, ScoreCorrectionRequest } from '../domain/ScoreCorrection';
import { sha256Json } from '@/main/domain/sha256Json';

/** Adapts completed Final recovery evidence to score review without making the firing executor own scores. */
export class FinalFiringScoreCorrectionCaseSource {
  constructor(
    private readonly recoveries: IFinalRecoveryRepository,
    private readonly firings: IFinalFiringRepository,
  ) {}
  list(basis: ScoreCorrectionBasis): ScoreCorrectionEvidence[] {
    return this.eligible(basis).map((source) => ({
      option: {
        id: source.value.id,
        summary: 'Final recovery: ' + source.value.summary,
        decisionId: source.ruling.id,
        decision: source.ruling.statement,
      },
      revision: () => sha256Json(source),
      validate: (request) => this.validate(request, basis, source),
    }));
  }
  private validate(
    request: ScoreCorrectionRequest,
    basis: ScoreCorrectionBasis,
    { run, value }: ReturnType<FinalFiringScoreCorrectionCaseSource['eligible']>[number],
  ) {
    const firing = run.request;
    const series = firing.seriesIndex;
    if (basis.seriesShotCounts[series] !== 5)
      throw new Error('Reconcile the original five-shot Final result series first');
    const offset = basis.seriesShotCounts.slice(0, series).reduce((sum, count) => sum + count, 0);
    const missingEstShot = isP25FinalEstReplacement({
      incidentType: firing.finalIncident,
      procedureProfile: value.procedureProfile,
    });
    if (missingEstShot && firing.shotsToFire !== 1)
      throw new Error('A P25 Final EST replacement must contain one shot');
    const start = offset + (firing.remedy === 'COMPLETE_REMAINING_SHOTS' ? firing.recordedShots : 0);
    const evidence = run.evidence!;
    if (request.changes.length !== evidence.shots.length)
      throw new Error('Review every authorized recovery shot together');
    const changes = [...request.changes].sort((a, b) => a.shotIndex - b.shotIndex);
    for (const [index, shot] of evidence.shots.entries()) {
      const change = changes[index]!;
      const validSlot = missingEstShot
        ? change.shotIndex >= offset && change.shotIndex < offset + 5
        : change.shotIndex === start + index;
      if (change.operation !== 'REPLACE' || !validSlot || change.sourceShotId !== shot.shotId)
        throw new Error('Replace the authorized original Final slots with recovery shot IDs in firing order');
      if (firing.remedy === 'COMPLETE_REMAINING_SHOTS' && basis.shots[change.shotIndex]?.scoreX10 !== 0)
        throw new Error('Final completion can only replace the original missing-shot zero slots');
    }
  }
  private eligible(basis: ScoreCorrectionBasis) {
    if (basis.resultScope !== 'FINAL') return [];
    const cases = this.recoveries.findCasesByEvent(basis.eventId);
    const byCase = this.recoveries.findEntries(cases.map((item) => item.id));
    return cases.flatMap((value) => {
      const entries = byCase.get(value.id) ?? [];
      if (finalRecoveryStatus(entries) !== 'COMPLETED') return [];
      const { ruling, authorization, completion } = finalRecoveryDecisions(entries);
      if (!ruling || !authorization || !completion) return [];
      const runs = this.firings
        .list(value.id)
        .filter(
          (run) =>
            !(isP25FinalEstReplacement(value) && (authorization.shotCount !== 1 || run.request.shotsToFire !== 1)) &&
            run.request.participantId === basis.participantId &&
            run.request.competitionId === value.competitionId &&
            run.request.authorizationId === authorization.id &&
            value.affectedLaneIds.includes(run.intent.laneId) &&
            run.evidence?.status === 'COMPLETED' &&
            !run.evidence.captureIssues.length &&
            run.evidence.shots.length === run.request.shotsToFire &&
            run.evidence.shots.every((shot) => shot.eligible),
        );
      if (runs.length !== 1) return [];
      return [{ value, ruling, authorization, completion, run: runs[0]! }];
    });
  }
}
