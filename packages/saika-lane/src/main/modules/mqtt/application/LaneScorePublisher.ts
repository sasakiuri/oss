// SPDX-License-Identifier: MIT
/** Publishes a retained score from one persisted session snapshot at QoS 1. */

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import type { LaneScorePayload } from '@sasakiuri/saika-protocol/LaneScore';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';
import { projectShotResult, type ShotResultProjectionCapability } from '@sasakiuri/saika-rules';

import { isRecordedMatchSeries } from '@/main/modules/competition/domain/CompetitionShotModePolicy';
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { resolveCompetitionShotPlacement } from '@/main/modules/competition/domain/ShotCompetitionPlacement';
import type { ILaneAssignmentReader } from '@/main/modules/lane-assignment';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { Shot } from '@/main/modules/session/domain/Shot';
import { readMirroredLaneId } from '@/main/modules/settings/application/MirroredSettings';
import type { ShotRecordedEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { ILocalStorage } from '@/shared/storage/ILocalStorage';

type LaneScoreStage = LaneScorePayload['stages'][number];

export class LaneScorePublisher {
  private readonly mqttClient: IMqttClientService;
  private readonly storage: ILocalStorage;
  private readonly competitionRepository: ICompetitionRepository;
  private readonly sessionRepository: ISessionRepository;
  private readonly publications = new SerialQueue();

  constructor(
    mqttClient: IMqttClientService,
    eventBus: IEventBus,
    storage: ILocalStorage,
    competitionRepository: ICompetitionRepository,
    sessionRepository: ISessionRepository,
    private readonly assignments: ILaneAssignmentReader,
    private readonly canPublish: () => boolean = () => true,
  ) {
    this.mqttClient = mqttClient;
    this.storage = storage;
    this.competitionRepository = competitionRepository;
    this.sessionRepository = sessionRepository;

    eventBus.on('ShotRecorded', (event: ShotRecordedEvent) => {
      if (event.acquisitionContext?.shotDisposition === 'ISOLATED') return;
      // Only publish score for MATCH shots
      if (event.shot.mode.value !== 'MATCH') return;
      void this.publishCurrentScore().catch((error: unknown) => this.logPublishError(error));
    });
    eventBus.on('SessionReset', () => {
      void this.publishCurrentScore().catch((error: unknown) => this.logPublishError(error));
    });
  }

  /**
   * Publishes the current score (for re-publishing Retain topics on reconnect).
   */
  publishCurrentScore(competitionId?: string, finalSnapshotCommandId?: string): Promise<void> {
    // Later publications still run after a transient failure; the rejection goes to this caller.
    return this.publications.run(() => this.publishScoreInternal(competitionId, finalSnapshotCommandId));
  }

  /** Removes the retained score after any publication already queued. */
  clear(competitionId: string, laneId: string): Promise<void> {
    return this.publications.run(() =>
      this.mqttClient.publish(mqttTopics.laneScore(competitionId, laneId), '', { qos: 1, retain: true }),
    );
  }

  private finalAssignment(
    competitionId: string,
    sessionId: string,
    startedAt: Date,
  ): LaneScorePayload['sourceAssignment'] {
    const registered = this.assignments.registeredSessionAssignment(competitionId, sessionId);
    if (registered !== undefined)
      return registered?.registeredSessionId === sessionId && registered.sessionStartedAt === startedAt.toISOString()
        ? registered
        : null;
    const assignment = this.assignments.current(competitionId);
    if (
      !assignment?.athlete?.id ||
      !assignment.assignedAt ||
      !(Date.parse(assignment.assignedAt) < startedAt.getTime())
    )
      return null;
    return {
      participantId: assignment.athlete.id,
      assignedAt: assignment.assignedAt,
      sessionStartedAt: startedAt.toISOString(),
    };
  }

  private async publishScoreInternal(competitionId?: string, finalSnapshotCommandId?: string): Promise<void> {
    if (!this.mqttClient.isConnected() || !this.canPublish()) return;

    const competition = competitionId
      ? await this.competitionRepository.findById(competitionId)
      : await this.competitionRepository.findActive();
    if (!competition) return;

    const laneId = readMirroredLaneId(this.storage);

    const session = await this.sessionRepository.findById(competition.sessionId);
    if (!session) throw new Error(`Session ${competition.sessionId} is unavailable for score publication`);
    const projection = competition.config.resultProjection;
    const builtScore = this.buildStages(session.allShots, competition, projection);
    const payload = JSON.stringify({
      competitionId: competition.id,
      laneId,
      sessionId: competition.sessionId,
      totalScoreX10: builtScore.totalScoreX10,
      totalShotCount: builtScore.totalShotCount,
      acc: competition.config.acc,
      stages: builtScore.stages,
      ...(projection
        ? {
            resultProjection: projection,
            sourceTotalScoreX10: builtScore.sourceTotalScoreX10,
          }
        : {}),
      ...(finalSnapshotCommandId
        ? {
            finalSnapshotCommandId,
            sourceAssignment: this.finalAssignment(competition.id, session.id, session.startedAt),
          }
        : {}),
      publishedAt: new Date().toISOString(),
    } satisfies LaneScorePayload);

    const topic = mqttTopics.laneScore(competition.id, laneId);

    await this.mqttClient.publish(topic, payload, { qos: 1, retain: true });
  }

  private logPublishError(error: unknown): void {
    const logger = getLogger();
    logger.error('[LaneScorePublisher] Failed to publish score', 'mqtt', {
      error: errorMessage(error),
    });
  }

  private buildStages(
    shots: readonly Shot[],
    competition: CompetitionState,
    projection: ShotResultProjectionCapability | undefined,
  ): { stages: LaneScoreStage[]; totalScoreX10: number; totalShotCount: number; sourceTotalScoreX10?: number } {
    const matchShots = shots.filter((shot) => shot.mode.isMatch());
    const placements = matchShots.map((shot) => ({
      shot,
      placement: resolveCompetitionShotPlacement(shot, shots, competition),
    }));
    const stages: LaneScoreStage[] = [];
    let totalScoreX10 = 0;
    let totalShotCount = 0;
    let sourceTotalScoreX10 = 0;

    for (const [stageIndex, stage] of competition.config.stages.entries()) {
      if (!stage.scored) continue;
      const seriesData: LaneScoreStage['series'] = [];
      let stageTotalX10 = 0;
      let sourceStageTotalX10 = 0;
      for (const [seriesIndex, series] of stage.series.entries()) {
        if (!isRecordedMatchSeries(stage, series)) continue;
        const seriesShots = placements
          .filter(({ placement }) => placement.stageIndex === stageIndex && placement.seriesIndex === seriesIndex)
          .sort((left, right) => left.shot.shotNumber - right.shot.shotNumber);
        const sourceShotsX10 = seriesShots.map(({ shot }) => shot.score.value);
        const resultShotsX10 = projection
          ? sourceShotsX10.map((score) => projectShotResult(projection, score).resultScoreX10)
          : sourceShotsX10;
        const seriesTotalX10 = resultShotsX10.reduce((sum, score) => sum + score, 0);
        const sourceSeriesTotalX10 = sourceShotsX10.reduce((sum, score) => sum + score, 0);
        stageTotalX10 += seriesTotalX10;
        sourceStageTotalX10 += sourceSeriesTotalX10;
        totalShotCount += seriesShots.length;
        seriesData.push({
          seriesIndex,
          shots: resultShotsX10,
          seriesTotalX10,
          isComplete: seriesShots.length >= series.maxShots,
          ...(projection ? { sourceShotsX10, sourceSeriesTotalX10 } : {}),
        });
      }
      stages.push({
        stageIndex,
        stageName: stage.name,
        stageTotalX10,
        series: seriesData,
        ...(projection ? { sourceStageTotalX10 } : {}),
      });
      totalScoreX10 += stageTotalX10;
      sourceTotalScoreX10 += sourceStageTotalX10;
    }
    if (totalShotCount !== matchShots.length) throw new Error('MATCH history contains shots outside scored series');
    return { stages, totalScoreX10, totalShotCount, ...(projection ? { sourceTotalScoreX10 } : {}) };
  }
}
