// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import { QualificationRecoveryStatePayloadSchema } from '@sasakiuri/saika-protocol/QualificationRecovery';
import { mqttTopics } from '@sasakiuri/saika-protocol/topics';

import type {
  IQualificationRecoveryControl,
  QualificationRecoveryRunRecord,
} from '@/main/modules/qualification-recovery';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

import type { IMqttClientService } from '../domain/IMqttClientService';

export class QualificationRecoveryStatePublisher {
  private readonly publications = new SerialQueue();

  constructor(
    private readonly mqttClient: IMqttClientService,
    eventBus: IEventBus,
    private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>,
    private readonly control: IQualificationRecoveryControl,
  ) {
    eventBus.on('QualificationRecoveryChanged', (event) => {
      void this.publish(event.state).catch((error: unknown) => this.logPublishError(error));
    });
  }

  publishCurrentState(competitionId?: string): Promise<void> {
    const state = this.control.getLatest(competitionId);
    return state ? this.publish(state) : Promise.resolve();
  }

  /** Removes the retained state after any publication already queued. */
  clear(competitionId: string, laneId: string): Promise<void> {
    return this.enqueue(() => this.mqttClient.publish(this.topic(competitionId, laneId), '', { qos: 1, retain: true }));
  }

  private publish(state: QualificationRecoveryRunRecord): Promise<void> {
    return this.enqueue(async () => {
      if (!this.mqttClient.isConnected()) return;
      const laneId = this.laneIdentity.laneId();
      const payload = QualificationRecoveryStatePayloadSchema.parse({
        schemaVersion: 1,
        laneId,
        runId: state.runId,
        sequenceId: state.sequenceId,
        decisionId: state.decisionId,
        interruptionId: state.interruptionId,
        competitionId: state.competitionId,
        stageIndex: state.stageIndex,
        seriesIndex: state.seriesIndex,
        expectedMatchProgramId: state.expectedMatchProgramId,
        executionProgramId: state.executionProgramId,
        expectedSeriesShotLimit: state.expectedSeriesShotLimit,
        expectedRecordedShots: state.expectedRecordedShots,
        authorization: state.authorization,
        targetProfileId: state.targetProfileId,
        loadAt: state.loadAt.toISOString(),
        officialName: state.officialName,
        decisionRuleReference: state.decisionRuleReference,
        decidedAt: state.decidedAt.toISOString(),
        startedAt: state.startedAt.toISOString(),
        status: state.status,
        terminalReason: state.terminalReason,
        terminalAt: state.terminalAt?.toISOString() ?? null,
        shots: state.shots.map((shot) => ({
          shotId: shot.shotId,
          observationId: shot.observationId,
          firedAt: shot.firedAt.toISOString(),
          recordedAt: shot.recordedAt.toISOString(),
        })),
        publishedAt: new Date().toISOString(),
      });
      await this.mqttClient.publish(this.topic(state.competitionId, laneId), JSON.stringify(payload), {
        qos: 1,
        retain: true,
      });
    });
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    return this.publications.run(operation);
  }

  private topic(competitionId: string, laneId: string): string {
    return mqttTopics.qualificationRecoveryState(competitionId, laneId);
  }

  private logPublishError(error: unknown): void {
    getLogger().error('[QualificationRecoveryStatePublisher] Failed to publish state', 'mqtt', {
      error: errorMessage(error),
    });
  }
}
