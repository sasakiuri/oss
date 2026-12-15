// SPDX-License-Identifier: MIT
import {
  VistaSnapshotSchema,
  type VistaCatalog,
  type VistaIdentity,
  type VistaSnapshot,
} from '@sasakiuri/saika-protocol/Vista';

import type { ICompetitionShotJournal } from '@/main/modules/mqtt';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type { MqttControlSnapshotDto, ResultScope } from '@/shared/ipc/contracts';

import { vistaDigest } from './directorVistaDefinition';
import { VistaSnapshotAssembler, type DirectorVistaBoards } from './VistaSnapshotAssembler';
import { VistaSnapshotProjector } from './VistaSnapshotProjector';
import { VistaSourceHistory, type VistaOperationSources } from './VistaSourceHistory';
import { missingResetOperations, type DirectorVistaResultProjection } from './VistaSourceModel';
import { VistaSourceRecorder } from './VistaSourceRecorder';
import type { IVistaSourceStore } from './VistaSourceStore';

export type { DirectorVistaBoards } from './VistaSnapshotAssembler';
export type { VistaOperationSources } from './VistaSourceHistory';

type RankingScope = 'relay' | 'event';

/**
 * Director's Vista source: a durable read projection with no competition command ports. VistaSourceRecorder
 * saves each observed competition, VistaSnapshotAssembler builds a subject's snapshot with
 * VistaSnapshotProjector, and this class answers the Vista catalog and snapshot reads.
 */
export class DirectorVistaSource {
  private readonly projector: VistaSnapshotProjector;
  private readonly recorder: VistaSourceRecorder;
  private readonly assembler: VistaSnapshotAssembler;

  constructor(
    private readonly store: IVistaSourceStore,
    operationSources: VistaOperationSources,
    registry: CompetitionTypeRegistry,
    journal: ICompetitionShotJournal,
    boards: DirectorVistaBoards,
    private readonly identity: VistaIdentity,
    now: () => number = Date.now,
    projectResults?: (eventId: string, scope: ResultScope) => Promise<DirectorVistaResultProjection[]>,
  ) {
    const history = new VistaSourceHistory(store, operationSources, registry, journal, now);
    this.projector = new VistaSnapshotProjector(history);
    this.recorder = new VistaSourceRecorder(store, history);
    this.assembler = new VistaSnapshotAssembler(
      store,
      history,
      this.projector,
      this.recorder,
      boards,
      identity,
      projectResults,
    );
  }

  /** Synchronous event capture also retains prior competitions when physical Lanes are reused. */
  observe(snapshot: MqttControlSnapshotDto): void {
    this.recorder.observe(snapshot);
  }

  catalog(): VistaCatalog {
    this.recorder.refreshCompletedTransfers();
    return {
      identity: this.identity,
      subjects: this.store.rows().flatMap((row) => {
        const { source } = row;
        const reason =
          source.reason ??
          (source.frozenShotIds !== null && !source.frozenOperations && !this.assembler.hasPublishedArchive(row)
            ? missingResetOperations
            : null);
        const subject = {
          eventCode: source.competition.competitionTypeId,
          competition: source.championship,
          relay: source.relay,
          availability: source.definition && !reason ? ('available' as const) : ('unsupported' as const),
          reason,
        };
        return [
          { ...subject, id: `${row.id}:relay`, label: `${this.projector.label(source)} · Current competition` },
          ...(source.eventId
            ? [
                {
                  ...subject,
                  id: `${row.id}:event`,
                  label: `${this.projector.label(source)} · Event results · all relays`,
                },
              ]
            : []),
        ];
      }),
    };
  }

  /** The selected subject fixes the ranking scope, including after finish, reset and restoration. */
  async snapshot(subjectId: string): Promise<VistaSnapshot> {
    const match = /^(.*):(relay|event)$/.exec(subjectId);
    if (!match) throw new Error('Select a current competition or event-results Vista subject');
    const scope = match[2] as RankingScope;
    const { eventRanking, ...snapshot } = await this.assembler.canonicalSnapshot(match[1]!);
    if (scope === 'event' && !eventRanking)
      throw new Error('Event results have not been acquired for this competition');
    return VistaSnapshotSchema.parse({
      ...snapshot,
      subjectId,
      generation: vistaDigest({ generation: snapshot.generation, scope }),
      label: `${snapshot.label} · ${scope === 'relay' ? 'Current competition' : 'Event results · all relays'}`,
      ranking: scope === 'event' ? eventRanking : snapshot.ranking,
    });
  }
}
