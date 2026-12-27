// SPDX-License-Identifier: Apache-2.0
/** Publishes recorded shots with competition context at QoS 1 without retention. */

import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { resolveCompetitionShotPlacement } from '@/main/modules/competition/domain/ShotCompetitionPlacement';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { ShotRecordedEvent } from '@/main/shared-infra/events/coreEvents';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import { toCompetitionShotPayload } from './ShotMqttPayloadMapper';

export class CompetitionShotPublisher {
  private readonly mqttClient: IMqttClientService;
  private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>;
  private readonly competitionRepository: ICompetitionRepository;
  private readonly sessionRepository: ISessionRepository;

  constructor(
    mqttClient: IMqttClientService,
    eventBus: IEventBus,
    laneIdentity: Pick<LaneIdentity, 'laneId'>,
    competitionRepository: ICompetitionRepository,
    sessionRepository: ISessionRepository,
    /** Shots that a dedicated workflow publishes on its own topic. */
    private readonly ownedElsewhere: (shotId: string) => boolean,
  ) {
    this.mqttClient = mqttClient;
    this.laneIdentity = laneIdentity;
    this.competitionRepository = competitionRepository;
    this.sessionRepository = sessionRepository;

    eventBus.on('ShotRecorded', (event: ShotRecordedEvent) => {
      void this.publishShot(event).catch((error: unknown) => {
        getLogger().error('[CompetitionShotPublisher] Failed to publish shot', 'mqtt', {
          error: errorMessage(error),
        });
      });
    });
  }

  private async publishShot(event: ShotRecordedEvent): Promise<void> {
    if (!this.mqttClient.isConnected()) return;

    // An independent workflow owns this evidence and is responsible for its
    // dedicated transport. Raw hardware evidence remains available separately.
    if (event.acquisitionContext?.shotDisposition === 'ISOLATED' || event.shot.competitionContext?.shootOff) return;

    const scope = this.mqttClient.connectionScope;
    const laneId = this.laneIdentity.laneId();
    const competition = await this.competitionRepository.findActive();
    if (!competition) return;

    // The shoot-off publisher captured this shot synchronously when it was recorded. Suppressing it here keeps a
    // tie-break shot out of Director's MATCH evidence and firing-window detection.
    if (this.ownedElsewhere(event.shot.id)) return;

    const shot = event.shot;
    const session = await this.sessionRepository.findById(event.aggregateId);
    // Only the reconnect workflow may replay history. Never report an earlier Lane's shot as live.
    if (scope !== this.mqttClient.connectionScope || laneId !== this.laneIdentity.laneId()) return;
    if (!session) throw new Error(`Session ${event.aggregateId} is unavailable for shot publication`);
    const placement = resolveCompetitionShotPlacement(shot, session.allShots, competition);

    const payload = JSON.stringify(
      toCompetitionShotPayload({
        laneId,
        shot,
        competitionId: competition.id,
        sessionId: event.aggregateId,
        placement,
        scored: competition.config.stages[placement.stageIndex]!.scored,
        isReplay: false,
      }),
    );

    const topic = mqttTopics.competitionShot(competition.id, laneId);

    await this.mqttClient.publish(topic, payload, { qos: 1, retain: false });
  }
}
