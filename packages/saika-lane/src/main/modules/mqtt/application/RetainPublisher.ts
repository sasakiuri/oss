// SPDX-License-Identifier: Apache-2.0
/** Republishes retained state after reconnecting and marks replayed shots with isReplay=true. */

import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { CompetitionShotHistory } from '@/main/modules/competition/domain/ShotCompetitionPlacement';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { Shot } from '@/main/modules/session/domain/Shot';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import type { HardwareStatePublisher } from './HardwareStatePublisher';
import type { LaneCompetitionStatePublisher } from './LaneCompetitionStatePublisher';
import { isCompetitionTopic, type CompetitionRetainedTopic, type RetainedTopic } from './RetainedTopic';
import { toCompetitionShotPayload } from './ShotMqttPayloadMapper';

export interface RetainPublisherDeps {
  mqttClient: IMqttClientService;
  laneIdentity: Pick<LaneIdentity, 'laneId'>;
  competitionRepository: ICompetitionRepository;
  sessionRepository: ISessionRepository;
  hardwarePublisher: Pick<HardwareStatePublisher, 'publishState'>;
  /** Republished by scope: `lane`, then once READY `ready`, `competition` and `assignment`. */
  retainedTopics: readonly RetainedTopic[];
  /** Published again after the shot replay, which tells Director that the replay is complete. */
  competitionStatePublisher: Pick<LaneCompetitionStatePublisher, 'publishCurrentState'>;
  /** Shots a dedicated workflow captured; like live publication, replay leaves them to that workflow's topic. */
  shotOwnedElsewhere: (shotId: string) => boolean;
  /** Competition-owned topics wait until Lane startup is READY. */
  canPublishCompetition: () => boolean;
}

interface Destination {
  brokerUrl: string;
  laneId: string;
}

interface ShotReplay {
  since: Date;
  manual?: Destination & { competitionId: string; sessionId: string };
}

export class RetainPublisher {
  private replay: ShotReplay | null = { since: new Date(0) };
  private destination?: Destination;
  private isInitialConnect = true;
  private connection = new AbortController();
  private reconnectReplay?: Promise<void>;

  constructor(private readonly deps: RetainPublisherDeps) {}

  /**
   * Registers with MqttClientService's onConnect/onDisconnect.
   * Does not republish on the initial connection (since connectMqtt in mqtt.module publishes manually).
   */
  registerCallbacks(initialConnectionAlreadyOccurred: boolean = false, destination?: Destination): void {
    this.destination = destination;
    this.reconnectReplay = undefined;
    this.isInitialConnect = !initialConnectionAlreadyOccurred;
    this.deps.mqttClient.onDisconnect(() => {
      if (this.destination !== destination) return;
      this.replay ??= { since: new Date() };
      // A stale replay must not signal completion or clear the next connection's backlog.
      this.connection.abort(new Error('MQTT disconnected during replay'));
      this.connection = new AbortController();
      this.reconnectReplay = undefined;
    });

    this.deps.mqttClient.onConnect(() => {
      if (this.destination !== destination) return;
      if (this.isInitialConnect) {
        this.isInitialConnect = false;
        return;
      }
      this.republishOnReconnect().catch((err: unknown) => {
        const logger = getLogger();
        logger.error('[RetainPublisher] Failed to republish on reconnect', 'mqtt', {
          error: errorMessage(err),
        });
      });
    });
  }

  /** A graceful disconnect removes the close listener. Bind this gap to the actual connection, not saved settings. */
  async recordManualDisconnect(): Promise<void> {
    const destination = this.destination;
    // Invalidate late callbacks before looking up the active competition.
    this.destination = undefined;
    if (!destination) return;
    if (!this.deps.canPublishCompetition()) {
      // A connection opened during startup cannot attest to the session at disconnect.
      this.replay = null;
      return;
    }
    if (this.replay?.manual) return;
    // Keep an earlier failed replay's start, but do not carry it to another broker without a verified scope.
    const since = this.replay?.since ?? new Date();
    this.replay = null;
    if (!destination.laneId) return;
    try {
      const competition = await this.deps.competitionRepository.findActive();
      if (!competition || this.destination || this.deps.laneIdentity.laneId() !== destination.laneId) return;
      this.replay = {
        since,
        manual: { ...destination, competitionId: competition.id, sessionId: competition.sessionId },
      };
    } catch (error) {
      // An unavailable competition must not prevent the operator from disconnecting.
      getLogger().warn('[RetainPublisher] Cannot identify the competition at disconnect', 'mqtt', {
        error: errorMessage(error),
      });
    }
  }

  private republishOnReconnect(): Promise<void> {
    return (this.reconnectReplay ??= this.republish());
  }

  /** Join the replacement socket's replay when a QoS 1 acknowledgement outlives the initial connection. */
  async republish(): Promise<void> {
    const destination = this.destination;
    const { signal } = this.connection;
    try {
      await this.publishRetained(signal);
    } catch (error) {
      // MQTT.js can drain its queue before emitting connect. Start or join exactly one replay for that socket.
      if (!signal.aborted || this.destination !== destination || !this.deps.mqttClient.isConnected()) throw error;
      return this.republishOnReconnect();
    }
  }

  private async publishRetained(signal: AbortSignal): Promise<void> {
    const destination = this.destination;
    const current = () => {
      signal.throwIfAborted();
      return this.destination === destination;
    };
    const replay = this.replay;
    const logger = getLogger();
    logger.info('[RetainPublisher] Republishing retained topics on reconnect', 'mqtt');

    // 1. Re-publish hardware state
    this.deps.hardwarePublisher.publishState();

    // Lane-owned topics; those of the `lane` scope, such as the safety state, survive without competition membership.
    for (const topic of this.deps.retainedTopics) {
      if (topic.scope !== 'lane') continue;
      await topic.publish();
      if (!current()) return;
    }
    if (!this.deps.canPublishCompetition()) return;
    for (const topic of this.deps.retainedTopics) {
      if (topic.scope !== 'ready') continue;
      await topic.publish();
      if (!current()) return;
    }

    // 2. Re-publish competition-related Retain topics
    const competition = await this.deps.competitionRepository.findActive();
    if (!current()) return;
    if (!competition) {
      if (this.replay === replay) this.replay = null;
      return;
    }

    // 3. Re-publish the competition topics together, then the assignment
    await Promise.all(this.competitionTopics('competition').map((topic) => topic.publish(competition.id)));
    if (!current()) return;
    for (const topic of this.competitionTopics('assignment')) {
      await topic.publish(competition.id);
      if (!current()) return;
    }

    // 4. Replay shot backlog recorded during disconnection (isReplay=true)
    if (replay) await this.replayBacklog(competition, () => signal.throwIfAborted(), replay);
    if (!current()) return;

    // 5. Re-publish LaneCompetitionState as replay completion notification
    // (MQTT_DESIGN.md 7.4: means for the director to detect replay completion)
    await this.deps.competitionStatePublisher.publishCurrentState();
    if (!current()) return;

    if (this.replay === replay) this.replay = null;
  }

  /**
   * Clears every retained topic the Lane publishes for a competition (`laneRetainedCompetitionTopics`) when leaving
   * it. Each owner clears its topic after the publications it already queued, so a state published by the leave
   * itself cannot reach the broker after the clear.
   */
  async clearCompetitionTopics(competitionId: string, laneId: string): Promise<void> {
    await Promise.all(
      this.deps.retainedTopics.filter(isCompetitionTopic).map((topic) => topic.clear(competitionId, laneId)),
    );
  }

  async replayTransferredSession(competitionId: string): Promise<void> {
    const { signal } = this.connection;
    const destination = this.destination;
    const laneId = this.deps.laneIdentity.laneId();
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (
        this.destination !== destination ||
        (destination && destination.laneId !== laneId) ||
        this.deps.laneIdentity.laneId() !== laneId
      ) {
        throw new Error('MQTT connection closed or Lane changed during transferred session replay');
      }
    };
    const competition = await this.deps.competitionRepository.findById(competitionId);
    assertCurrent();
    if (competition?.id !== competitionId) throw new Error('Transferred competition not found');
    // Transfer activation awaits every publish and must propagate delivery failures to the command handler.
    await this.replayBacklog(competition, assertCurrent);
    assertCurrent();
  }

  private competitionTopics(scope: CompetitionRetainedTopic['scope']): CompetitionRetainedTopic[] {
    return this.deps.retainedTopics.filter(isCompetitionTopic).filter((topic) => topic.scope === scope);
  }

  /** Replays the competition's session shots since a time, placed in that competition. */
  private async replayBacklog(
    competition: CompetitionState,
    assertCurrent: () => void,
    replay?: ShotReplay,
  ): Promise<void> {
    const { since, manual } = replay ?? { since: new Date(0) };
    const logger = getLogger();
    const { id: competitionId, sessionId } = competition;
    const destination = this.destination;
    if (
      manual &&
      (manual.brokerUrl !== destination?.brokerUrl ||
        manual.laneId !== destination.laneId ||
        competitionId !== manual.competitionId ||
        sessionId !== manual.sessionId)
    )
      return;
    const session = await this.deps.sessionRepository.findById(sessionId);
    assertCurrent();
    if (!replay && session?.id !== sessionId) throw new Error('Transferred session not found');
    if (!session) return;

    // Compare times on Lane's clock, while preserving target timestamps for firing order.
    const backlogShots = session.allShots
      .filter(
        (shot: Shot) =>
          shot.receivedAt >= since && !shot.competitionContext?.shootOff && !this.deps.shotOwnedElsewhere(shot.id),
      )
      .sort((a: Shot, b: Shot) => a.timestamp.getTime() - b.timestamp.getTime());

    if (backlogShots.length === 0) return;

    logger.info(`[RetainPublisher] Replaying ${backlogShots.length} backlog shots`, 'mqtt', {
      competitionId,
      sessionId,
      since: since.toISOString(),
    });

    const laneId = this.deps.laneIdentity.laneId();
    const topic = mqttTopics.competitionShot(competitionId, laneId);

    const history = new CompetitionShotHistory(competition, session.allShots);
    for (const shot of backlogShots) {
      if ((replay && this.destination !== destination) || (manual && this.deps.laneIdentity.laneId() !== manual.laneId))
        return;
      const placement = history.placement(shot);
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
      assertCurrent();
    }
  }
}
