// SPDX-License-Identifier: Apache-2.0
/** Answers competition query requests through QueryBus and the MQTT response topic. */

import {
  LANE_QUERY_RESULT_SCHEMAS,
  LaneQueryErrorResponseSchema,
  LaneQueryRequestSchema,
  type LaneQueryErrorResponse,
  type LaneQueryMethod,
  type LaneQueryRequest,
} from '@sasakiuri/saika-protocol/LaneQuery';
import { mqttTopicFilters, mqttTopics, parseMqttTopic, type ParsedMqttTopicOf } from '@sasakiuri/saika-protocol/topics';

import { GetCompetitionStateToken } from '@/main/modules/competition';
import { decodeMqttPayload } from '@/main/modules/mqtt/application/decodeMqttPayload';
import { TopicSubscription } from '@/main/modules/mqtt/application/TopicSubscription';
import type { IMqttClientService } from '@/main/modules/mqtt/domain/IMqttClientService';
import { GetSessionScoreToken, GetShotHistoryToken } from '@/main/modules/session';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

type RpcRequestTopic = ParsedMqttTopicOf<'laneQueryRequest'>;

export class RpcRequestHandler {
  private readonly mqttClient: IMqttClientService;
  private readonly laneIdentity: Pick<LaneIdentity, 'laneId'>;
  private readonly queryBus: QueryBus;
  private readonly subscription: TopicSubscription;

  constructor(mqttClient: IMqttClientService, laneIdentity: Pick<LaneIdentity, 'laneId'>, queryBus: QueryBus) {
    this.mqttClient = mqttClient;
    this.laneIdentity = laneIdentity;
    this.queryBus = queryBus;
    this.subscription = new TopicSubscription(mqttClient, {
      listenBeforeSubscribe: false,
      unsubscribeErrors: 'rethrow-while-connected',
    });
  }

  /**
   * Subscribes to the RPC request topic
   *
   * @param competitionId - Target competition ID
   */
  async subscribe(competitionId: string): Promise<void> {
    await this.unsubscribe();

    const laneId = this.laneIdentity.laneId();
    const scope = this.mqttClient.connectionScope;
    const { isCurrent } = this.subscription.competitionGuard();
    const isSubscribed = () =>
      isCurrent() && scope === this.mqttClient.connectionScope && laneId === this.laneIdentity.laneId();
    await this.subscription.open(mqttTopicFilters.laneQueryRequests(competitionId, laneId), (msgTopic, payload) => {
      const parsed = parseMqttTopic(msgTopic);
      if (parsed?.kind !== 'laneQueryRequest' || parsed.competitionId !== competitionId || parsed.laneId !== laneId)
        return;
      // Even an error response needs a usable request ID on its topic.
      if (!isSubscribed() || !LaneQueryErrorResponseSchema.shape.requestId.safeParse(parsed.requestId).success) return;

      void this.handleRequest(parsed, payload, isSubscribed);
    });
  }

  /**
   * Unsubscribes
   */
  async unsubscribe(): Promise<void> {
    await this.subscription.close();
  }

  /**
   * Processes an RPC request
   */
  private async handleRequest(parsed: RpcRequestTopic, payload: Buffer, isSubscribed: () => boolean): Promise<void> {
    const logger = getLogger();
    const responseTopic = mqttTopics.laneQueryResponse(parsed.competitionId, parsed.laneId, parsed.requestId);

    const decoded = decodeMqttPayload(payload, LaneQueryRequestSchema);
    if (decoded.status === 'invalid-json') {
      await this.publishError(
        responseTopic,
        parsed.requestId,
        'INVALID_JSON',
        'Failed to parse request JSON',
        'unknown',
      );
      return;
    }
    if (decoded.status === 'invalid-payload') {
      await this.publishError(responseTopic, parsed.requestId, 'INVALID_REQUEST', decoded.error.message, 'unknown');
      return;
    }

    const request = decoded.data;
    if (request.requestId !== parsed.requestId) {
      await this.publishError(
        responseTopic,
        parsed.requestId,
        'INVALID_REQUEST',
        'Request ID does not match topic',
        'unknown',
      );
      return;
    }

    try {
      // The protocol schema of the method decides the result's keys and their order, not the IPC DTO.
      const result = LANE_QUERY_RESULT_SCHEMAS[request.method].parse(await this.query(request, parsed.competitionId));
      if (!isSubscribed()) return;
      await this.publishSuccess(responseTopic, parsed.requestId, request.method, result);
    } catch (error) {
      if (!isSubscribed()) return;
      const message = errorMessage(error);
      const errorCode =
        error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
          ? error.code
          : 'INTERNAL_ERROR';
      logger.error(`[RpcRequestHandler] Failed to handle RPC request: ${request.method}`, 'mqtt', {
        error: message,
        requestId: parsed.requestId,
      });
      await this.publishError(responseTopic, parsed.requestId, errorCode, message, request.method);
    }
  }

  private query(request: LaneQueryRequest, competitionId: string): Promise<unknown> {
    switch (request.method) {
      case 'get-shot-list':
        return this.queryBus.execute(GetShotHistoryToken, { sessionId: request.params.sessionId });
      case 'get-score':
        return this.queryBus.execute(GetSessionScoreToken, { sessionId: request.params.sessionId });
      case 'get-competition-state':
        return this.queryBus.execute(GetCompetitionStateToken, { competitionId });
    }
  }

  /**
   * Publishes a success response
   */
  private async publishSuccess(
    topic: string,
    requestId: string,
    method: LaneQueryMethod,
    result: unknown,
  ): Promise<void> {
    const response = JSON.stringify({
      requestId,
      method,
      ok: true,
      result,
      respondedAt: new Date().toISOString(),
    });

    await this.mqttClient.publish(topic, response, { qos: 1, retain: false });
  }

  /**
   * Publishes an error response
   */
  private async publishError(
    topic: string,
    requestId: string,
    code: string,
    message: string,
    method: string,
  ): Promise<void> {
    const response = JSON.stringify({
      requestId,
      method,
      ok: false,
      error: { code, message },
      respondedAt: new Date().toISOString(),
    } satisfies LaneQueryErrorResponse);

    try {
      await this.mqttClient.publish(topic, response, { qos: 1, retain: false });
    } catch (err) {
      getLogger().error('[RpcRequestHandler] Failed to publish error response', 'mqtt', {
        error: errorMessage(err),
      });
    }
  }
}
