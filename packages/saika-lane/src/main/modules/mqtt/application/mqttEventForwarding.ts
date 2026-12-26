// SPDX-License-Identifier: Apache-2.0
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

/**
 * Broker connection and Director cue changes, and the changes of the safety state and Director membership this module
 * serves to the renderer.
 */
export const mqttEventForwarding: readonly EventForwardingRule[] = [
  {
    eventType: 'SafetyStopChanged',
    event: 'safetyStopChanged',
    extractPayload: (event) => event.state,
  },
  {
    eventType: 'CompetitionCueChanged',
    event: 'competitionCueChanged',
    extractPayload: (event) => ({
      competitionId: event.aggregateId,
      cue: event.cue,
    }),
  },
  {
    eventType: 'DirectorMembershipChanged',
    event: 'directorMembershipChanged',
    extractPayload: (event) => ({
      competitionId: event.competitionId,
      revision: event.revision,
    }),
  },
  {
    eventType: 'MqttConnected',
    event: 'mqttStatusChanged',
    extractPayload: (event) => ({
      status: 'connected',
      ...(event.error ? { error: event.error } : {}),
      brokerUrl: event.brokerUrl,
      laneId: event.laneId,
    }),
  },
  {
    eventType: 'MqttDisconnected',
    event: 'mqttStatusChanged',
    extractPayload: (event) => ({
      status: 'disconnected',
      ...(event.reason ? { error: event.reason } : {}),
    }),
  },
];
