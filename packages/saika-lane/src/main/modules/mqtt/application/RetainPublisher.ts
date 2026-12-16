// SPDX-License-Identifier: MIT
/** Republishes retained state after reconnecting and marks replayed shots with isReplay=true. */

import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { resolveCompetitionShotPlacement } from '@/main/modules/competition/domain/ShotCompetitionPlacement';
import type { LaneAssignments } from '@/main/modules/lane-assignment';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { Shot } from '@/main/modules/session/domain/Shot';
import { readMirroredLaneId } from '@/main/modules/settings/application/MirroredSettings';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { ILocalStorage } from '@/shared/storage/ILocalStorage';

import type { HardwareStatePublisher } from './HardwareStatePublisher';
import type { LaneCompetitionStatePublisher } from './LaneCompetitionStatePublisher';
import { isCompetitionTopic, type CompetitionRetainedTopic, type RetainedTopic } from './RetainedTopic';
import { toCompetitionShotPayload } from './ShotMqttPayloadMapper';

export interface RetainPublisherDeps {
  mqttClient: IMqttClientService;
  storage: ILocalStorage;
  competitionRepository: ICompetitionRepository;
  sessionRepository: ISessionRepository;
  hardwarePublisher: Pick<HardwareStatePublisher, 'publishState'>;
  /** Republished by scope: `lane`, then once READY `ready`, `competition` and `assignment`. */
  retainedTopics: readonly RetainedTopic[];
  /** Published again after the shot replay, which tells Director that the replay is complete. */
  competitionStatePublisher: Pick<LaneCompetitionStatePublisher, 'publishCurrentState'>;
  laneAssignments: Pick<LaneAssignments, 'clearStored'>;
  /** Shots a dedicated workflow captured; like live publication, replay leaves them to that workflow's topic. */
  shotOwnedElsewhere: (shotId: string) => boolean;
  /** Competition-owned topics wait until Lane startup is READY. */
  canPublishCompetition: () => boolean;
}

export class RetainPublisher {
  private disconnectedAt: Date | null = new Date(0);
  private isInitialConnect = true;

  constructor(private readonly deps: RetainPublisherDeps) {}

  /**
   * Registers with MqttClientService's onConnect/onDisconnect.
   * Does not republish on the initial connection (since connectMqtt in mqtt.module publishes manually).
   */
  registerCallbacks(initialConnectionAlreadyOccurred: boolean = false): void {
    this.isInitialConnect = !initialConnectionAlreadyOccurred;
    this.deps.mqttClient.onDisconnect(() => {
      this.disconnectedAt ??= new Date();
    });

    this.deps.mqttClient.onConnect(() => {
      if (this.isInitialConnect) {
        this.isInitialConnect = false;
        return;
      }
      this.republish().catch((err: unknown) => {
        const logger = getLogger();
        logger.error('[RetainPublisher] Failed to republish on reconnect', 'mqtt', {
          error: errorMessage(err),
        });
      });
    });
  }

  /**
   * On reconnect, re-publishes all Retain topics and replays shots recorded during disconnection.
   */
  async republish(): Promise<void> {
    const logger = getLogger();
    logger.info('[RetainPublisher] Republishing retained topics on reconnect', 'mqtt');

    // 1. Re-publish hardware state
    this.deps.hardwarePublisher.publishState();

    // Lane-owned topics; those of the `lane` scope, such as the safety state, survive without competition membership.
    for (const topic of this.deps.retainedTopics) if (topic.scope === 'lane') await topic.publish();
    if (!this.deps.canPublishCompetition()) return;
    for (const topic of this.deps.retainedTopics) if (topic.scope === 'ready') await topic.publish();

    // 2. Re-publish competition-related Retain topics
    const competition = await this.deps.competitionRepository.findActive();
    if (!competition) {
      this.disconnectedAt = null;
      return;
    }

    // 3. Re-publish the competition topics together, then the assignment
    await Promise.all(this.competitionTopics('competition').map((topic) => topic.publish(competition.id)));
    for (const topic of this.competitionTopics('assignment')) await topic.publish(competition.id);

    // 4. Replay shot backlog recorded during disconnection (isReplay=true)
    if (this.disconnectedAt) {
      await this.replayBacklog(competition, this.disconnectedAt);
    }

    // 5. Re-publish LaneCompetitionState as replay completion notification
    // (MQTT_DESIGN.md 7.4: means for the director to detect replay completion)
    await this.deps.competitionStatePublisher.publishCurrentState();

    this.disconnectedAt = null;
  }

  /**
   * Clears every retained topic the Lane publishes for a competition (`laneRetainedCompetitionTopics`) when leaving
   * it. Each owner clears its topic after the publications it already queued, so a state published by the leave
   * itself cannot reach the broker after the clear.
   */
  async clearCompetitionTopics(competitionId: string, laneId: string): Promise<void> {
    try {
      await Promise.all(
        this.deps.retainedTopics.filter(isCompetitionTopic).map((topic) => topic.clear(competitionId, laneId)),
      );
    } finally {
      this.deps.laneAssignments.clearStored(competitionId);
    }
  }

  async replayTransferredSession(competitionId: string): Promise<void> {
    const competition = await this.deps.competitionRepository.findById(competitionId);
    if (!competition) throw new Error('Transferred competition not found');
    await this.replayBacklog(competition, new Date(0));
  }

  private competitionTopics(scope: CompetitionRetainedTopic['scope']): CompetitionRetainedTopic[] {
    return this.deps.retainedTopics.filter(isCompetitionTopic).filter((topic) => topic.scope === scope);
  }

  /** Replays the competition's session shots since a time, placed in that competition. */
  private async replayBacklog(competition: CompetitionState, since: Date): Promise<void> {
    const logger = getLogger();
    const { id: competitionId, sessionId } = competition;
    const session = await this.deps.sessionRepository.findById(sessionId);
    if (!session) return;

    // Filter shots recorded after disconnection (sorted by timestamp ascending)
    const backlogShots = session.allShots
      .filter((shot: Shot) => shot.timestamp >= since && !this.deps.shotOwnedElsewhere(shot.id))
      .sort((a: Shot, b: Shot) => a.timestamp.getTime() - b.timestamp.getTime());

    if (backlogShots.length === 0) return;

    logger.info(`[RetainPublisher] Replaying ${backlogShots.length} backlog shots`, 'mqtt', {
      competitionId,
      sessionId,
      since: since.toISOString(),
    });

    const laneId = readMirroredLaneId(this.deps.storage);
    const topic = mqttTopics.competitionShot(competitionId, laneId);

    for (const shot of backlogShots) {
      const placement = resolveCompetitionShotPlacement(shot, session.allShots, competition);
      const payload = JSON.stringify(
        toCompetitionShotPayload({
          laneId,
          shot,
          competitionId,
          sessionId,
          placement,
          scored: competition.config.stages[placement.stageIndex]!.scored,
          isReplay: true,
        }),
      );

      await this.deps.mqttClient.publish(topic, payload, { qos: 1, retain: false });
    }
  }
}
