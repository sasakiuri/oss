// SPDX-License-Identifier: Apache-2.0
/** Publishes persisted competition progress, converting internal phases through PhaseMapper. */

import type { LaneCompetitionStatePayload } from '@sasakiuri/saika-protocol/LaneState';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { mapToLanePhase } from '@/main/modules/mqtt/domain/PhaseMapper';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import { RetainedPublicationQueue, type PublishRetained } from './RetainedPublicationQueue';

export class LaneCompetitionStatePublisher {
  private readonly mqttClient: IMqttClientService;
  private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>;
  private readonly competitionRepository: ICompetitionRepository;
  private readonly publications: RetainedPublicationQueue;

  constructor(
    mqttClient: IMqttClientService,
    eventBus: IEventBus,
    laneIdentity: Pick<LaneIdentity, 'laneId'>,
    competitionRepository: ICompetitionRepository,
    private readonly getInterruption: (competitionId: string) => LaneInterruptionRecord | null = () => null,
    private readonly canPublish: () => boolean = () => true,
  ) {
    this.mqttClient = mqttClient;
    this.publications = new RetainedPublicationQueue(mqttClient);
    this.laneIdentity = laneIdentity;
    this.competitionRepository = competitionRepository;

    // One transition can emit both PhaseChanged and SeriesCompleted. Share the
    // queued read until it starts, keeping explicit command snapshots separate.
    const pending = new Map<string, IMqttClientService['connectionScope']>();
    const publishEventState = ({ aggregateId }: { aggregateId: string }): void => {
      const scope = mqttClient.connectionScope;
      if (pending.get(aggregateId) === scope) return;
      pending.set(aggregateId, scope);
      void this.publications
        .run((publish) => {
          if (pending.get(aggregateId) === scope) pending.delete(aggregateId);
          return this.publishStateInternal(publish, aggregateId);
        })
        .catch((error: unknown) => this.logPublishError(error));
    };
    eventBus.on('PhaseChanged', publishEventState);
    eventBus.on('StageAdvanced', publishEventState);
    eventBus.on('SeriesCompleted', publishEventState);
    eventBus.on('CompetitionProgressChanged', publishEventState);
    eventBus.on('CompetitionStarted', publishEventState);
    eventBus.on('CompetitionFinished', publishEventState);
    eventBus.on('CompetitionInterruptionChanged', publishEventState);
  }

  async publishCurrentState(competitionId?: string, finalSnapshotCommandId?: string): Promise<void> {
    const published = await this.publications.run((publish) =>
      this.publishStateInternal(publish, competitionId, finalSnapshotCommandId),
    );
    if (finalSnapshotCommandId && !published) throw new Error('Final competition state snapshot was not published');
  }

  /** Removes the retained state after any publication already queued. */
  clear(competitionId: string, laneId: string): Promise<void> {
    return this.publications.clear(mqttTopics.laneCompetitionState(competitionId, laneId));
  }

  private async publishStateInternal(
    publish: PublishRetained,
    competitionId?: string,
    finalSnapshotCommandId?: string,
  ): Promise<boolean> {
    if (!this.mqttClient.isConnected() || !this.canPublish()) return false;

    const competition = competitionId
      ? await this.competitionRepository.findById(competitionId)
      : await this.competitionRepository.findActive();
    if (!competition || !this.mqttClient.isConnected() || !this.canPublish()) return false;

    const laneId = this.laneIdentity.laneId();
    const currentStage = competition.config.stages[competition.currentStageIndex];
    if (!currentStage) return false;

    const currentSeries = currentStage.series[competition.currentSeriesIndex];

    const phase = mapToLanePhase(competition.phase, {
      scored: currentStage.scored,
      isCompetitionFinished: competition.phase === 'FINISHED',
      isConnected: true,
    });

    const payload = JSON.stringify({
      competitionId: competition.id,
      laneId,
      sessionId: competition.sessionId,
      phase,
      currentStage: {
        index: competition.currentStageIndex,
        name: currentStage.name,
        scored: currentStage.scored,
        totalSeries: currentStage.series.length,
      },
      currentSeries: {
        index: competition.currentSeriesIndex,
        shotsRecorded: competition.seriesShotCount,
        maxShots: currentSeries?.maxShots ?? 0,
      },
      awaitingSeriesStart: competition.phase === 'STAGE_ENTERED' || competition.phase === 'SERIES_ENTERED',
      ...toInterruptionPayload(this.getInterruption(competition.id)),
      ...(finalSnapshotCommandId ? { finalSnapshotCommandId } : {}),
      publishedAt: new Date().toISOString(),
    } satisfies LaneCompetitionStatePayload);

    const topic = mqttTopics.laneCompetitionState(competition.id, laneId);

    await publish(topic, payload);
    return true;
  }

  private logPublishError(error: unknown): void {
    const logger = getLogger();
    logger.error('[LaneCompetitionStatePublisher] Failed to publish state', 'mqtt', {
      error: errorMessage(error),
    });
  }
}

function toInterruptionPayload(
  record: LaneInterruptionRecord | null,
): Pick<LaneCompetitionStatePayload, 'interruption'> {
  if (!record) return {};
  return {
    interruption: {
      interruptionId: record.interruptionId,
      status: record.status,
      pausedAt: record.pausedAt.toISOString(),
      capturedAt: record.capturedAt.toISOString(),
      capturedRemainingSeconds: record.capturedRemainingSeconds,
      capturedTotalSeconds: record.capturedTotalSeconds,
      resumeAt: record.resumeAt?.toISOString() ?? null,
      authorizedRemainingSeconds: record.authorizedRemainingSeconds,
      unlimitedSightingShots: record.unlimitedSightingShots,
    },
  };
}
