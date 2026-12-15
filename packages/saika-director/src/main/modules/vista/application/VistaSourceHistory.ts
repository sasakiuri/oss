// SPDX-License-Identifier: MIT
import type { IFinalControlRepository } from '@/main/modules/final-control';
import { projectFinalOperation, type IFinalOperationRepository } from '@/main/modules/final-operations';
import type { CompetitionShotObservation, ICompetitionShotJournal } from '@/main/modules/mqtt';
import {
  completedReserveTransfers,
  type CompletedReserveTransfer,
  type IReserveTransferRepository,
} from '@/main/modules/reserve-lane-transfers';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';

import { vistaResultScope } from './directorVistaDefinition';
import type { VistaProjectionReaders } from './VistaSnapshotProjector';
import type { SavedSource, VistaOperations } from './VistaSourceModel';
import type { IVistaSourceStore, VistaLinkedResult, VistaParticipantRecord } from './VistaSourceStore';

/** The Final and reserve transfer history a Vista snapshot shows and an archive freezes. */
export interface VistaOperationSources {
  readonly finalOperations: Pick<
    IFinalOperationRepository,
    'findLatestRunByCompetition' | 'findShootOffShotsByRun' | 'findEntriesByRun'
  >;
  readonly finalControls: Pick<IFinalControlRepository, 'findByCompetition'>;
  readonly reserveTransfers: Pick<IReserveTransferRepository, 'list' | 'entries' | 'activationRevision'>;
}

/** The Director records a saved Vista subject is shown with: shots, Final and transfer operations, and results. */
export class VistaSourceHistory implements VistaProjectionReaders {
  constructor(
    private readonly store: IVistaSourceStore,
    private readonly operationSources: VistaOperationSources,
    readonly registry: CompetitionTypeRegistry,
    private readonly journal: ICompetitionShotJournal,
    readonly now: () => number,
  ) {}

  /** A reset may keep the Lane session ID, so its acknowledged publication boundary scopes the journal. */
  observations(source: SavedSource): CompetitionShotObservation[] {
    const observations = this.journal.findByCompetition(source.competition.competitionId);
    const firstPublications = new Map<string, number>();
    for (const shot of observations)
      firstPublications.set(
        shot.shotId,
        Math.min(firstPublications.get(shot.shotId) ?? Infinity, shot.publishedAt.getTime()),
      );
    const frozen = source.frozenShotIds ? new Set(source.frozenShotIds) : null;
    return observations.filter((shot) => {
      if (frozen && !frozen.has(shot.shotId)) return false;
      const window = source.shotWindows?.[shot.laneId];
      if (!window) return true;
      const publishedAt = firstPublications.get(shot.shotId)!;
      return (
        // Replays may first arrive after reset; their original firing time still belongs to the prior run.
        (window.after === null ||
          (publishedAt > Date.parse(window.after) && shot.firedAt.getTime() > Date.parse(window.after))) &&
        (window.before === null || publishedAt <= Date.parse(window.before))
      );
    });
  }

  resultLinks(source: SavedSource): VistaLinkedResult[] {
    if (!source.eventId) return [];
    return this.store.resultLinks(source.eventId, vistaResultScope(source.competition.competitionTypeId));
  }

  participant(id: string): VistaParticipantRecord | null {
    return this.store.participant(id);
  }

  operations(competitionId: string): VistaOperations {
    const finals = this.operationSources.finalOperations;
    const run = finals.findLatestRunByCompetition(competitionId);
    const shootOffShots = run ? finals.findShootOffShotsByRun(run.id) : [];
    const finalEntries = run ? finals.findEntriesByRun(run.id) : [];
    return {
      completedTransfers: this.completedTransfers(competitionId),
      decisions: this.operationSources.finalControls
        .findByCompetition(competitionId)
        .filter((decision) => !decision.voided),
      shootOff: run ? projectFinalOperation(run, finalEntries, shootOffShots).shootOff : null,
      shootOffShots,
    };
  }

  completedTransfers(competitionId: string): CompletedReserveTransfer[] {
    return completedReserveTransfers(this.operationSources.reserveTransfers, competitionId);
  }

  /** Changes when a reserve transfer's target becomes active. */
  transferRevision(): number {
    return this.operationSources.reserveTransfers.activationRevision();
  }
}
