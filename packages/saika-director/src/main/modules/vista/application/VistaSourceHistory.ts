// SPDX-License-Identifier: Apache-2.0
import type { EventLabels, IChampionshipRecordReader, ParticipantRecord } from '@/main/modules/championship';
import type { IFinalControlRepository } from '@/main/modules/final-control';
import { projectFinalOperation, type IFinalOperationRepository } from '@/main/modules/final-operations';
import type { DisplayShotObservation, ICompetitionShotJournal } from '@/main/modules/mqtt';
import {
  completedReserveTransfers,
  type CompletedReserveTransfer,
  type IReserveTransferRepository,
} from '@/main/modules/reserve-lane-transfers';
import type { EventResultLink, IEventResultRows } from '@/main/modules/results';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';

import { vistaResultScope } from './directorVistaDefinition';
import type { VistaProjectionReaders } from './VistaSnapshotProjector';
import type { SavedSource, VistaOperations } from './VistaSourceModel';

/**
 * The records of other modules a Vista subject is shown with: the Final and reserve transfer history a snapshot
 * shows and an archive freezes, the results its event filed, and its event and participants.
 */
export interface VistaRecordSources {
  readonly finalOperations: Pick<
    IFinalOperationRepository,
    'findLatestRunByCompetition' | 'findShootOffShotsByRun' | 'findEntriesByRun'
  >;
  readonly finalControls: Pick<IFinalControlRepository, 'findByCompetition'>;
  readonly reserveTransfers: Pick<IReserveTransferRepository, 'list' | 'entries' | 'activationRevision'>;
  readonly results: Pick<IEventResultRows, 'links' | 'relay'>;
  readonly championships: Pick<IChampionshipRecordReader, 'participant' | 'eventLabels' | 'event'>;
}

/**
 * The Director records a saved Vista subject is shown with: shots, Final and transfer operations, results, and its
 * event and participants.
 */
export class VistaSourceHistory implements VistaProjectionReaders {
  constructor(
    private readonly sources: VistaRecordSources,
    readonly registry: CompetitionTypeRegistry,
    private readonly journal: ICompetitionShotJournal,
    readonly now: () => number,
  ) {}

  /** A reset may keep the Lane session ID, so its acknowledged publication boundary scopes the journal. */
  observations(source: SavedSource): DisplayShotObservation[] {
    const id = source.competition.competitionId;
    const observations = this.journal.findForDisplay?.(id) ?? this.journal.findByCompetition(id);
    // Most live subjects have no reset boundaries. A window still needs the
    // first publication across the whole journal, including later replays.
    let firstPublications: Map<string, number> | undefined;
    const timestamps = new Map<string, number>();
    const timestamp = (value: string | null): number | null => {
      if (value === null) return null;
      let time = timestamps.get(value);
      if (time === undefined) {
        time = Date.parse(value);
        timestamps.set(value, time);
      }
      return time;
    };
    const frozen = source.frozenShotIds ? new Set(source.frozenShotIds) : null;
    return observations.filter((shot) => {
      if (frozen && !frozen.has(shot.shotId)) return false;
      const window = source.shotWindows?.[shot.laneId];
      if (!window) return true;
      firstPublications ??= firstPublicationTimes(observations);
      const publishedAt = firstPublications.get(shot.shotId)!;
      const after = timestamp(window.after);
      const before = timestamp(window.before);
      return (
        // Replays may first arrive after reset; their original firing time still belongs to the prior run.
        (after === null || (publishedAt > after && shot.firedAt.getTime() > after)) &&
        (before === null || publishedAt <= before)
      );
    });
  }

  resultLinks(source: SavedSource): EventResultLink[] {
    if (!source.eventId) return [];
    return this.sources.results.links(source.eventId, vistaResultScope(source.competition.competitionTypeId));
  }

  /** The relay of a result the competition produced for the event, if any. */
  resultRelay(eventId: string, competitionId: string): number | undefined {
    return this.sources.results.relay(eventId, competitionId);
  }

  participant(id: string): ParticipantRecord | null {
    return this.sources.championships.participant(id) ?? null;
  }

  eventLabels(eventId: string): EventLabels | undefined {
    return this.sources.championships.eventLabels(eventId);
  }

  /** The competition type the event is stored with, if the event exists. */
  eventType(eventId: string): string | undefined {
    return this.sources.championships.event(eventId)?.eventType;
  }

  operations(competitionId: string): VistaOperations {
    const finals = this.sources.finalOperations;
    const run = finals.findLatestRunByCompetition(competitionId);
    const shootOffShots = run ? finals.findShootOffShotsByRun(run.id) : [];
    const finalEntries = run ? finals.findEntriesByRun(run.id) : [];
    return {
      completedTransfers: this.completedTransfers(competitionId),
      decisions: this.sources.finalControls.findByCompetition(competitionId).filter((decision) => !decision.voided),
      shootOff: run ? projectFinalOperation(run, finalEntries, shootOffShots).shootOff : null,
      shootOffShots,
    };
  }

  completedTransfers(competitionId: string): CompletedReserveTransfer[] {
    return completedReserveTransfers(this.sources.reserveTransfers, competitionId);
  }

  /** Changes when a reserve transfer's target becomes active. */
  transferRevision(): number {
    return this.sources.reserveTransfers.activationRevision();
  }
}

function firstPublicationTimes(observations: readonly DisplayShotObservation[]): Map<string, number> {
  const firstPublications = new Map<string, number>();
  for (const shot of observations)
    firstPublications.set(
      shot.shotId,
      Math.min(firstPublications.get(shot.shotId) ?? Infinity, shot.publishedAt.getTime()),
    );
  return firstPublications;
}
