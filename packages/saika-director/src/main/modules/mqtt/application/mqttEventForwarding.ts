// SPDX-License-Identifier: Apache-2.0
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

import { toFiringWindowViolationDto } from './toFiringWindowViolationDto';
import { toShotObservationEvidenceDto } from './toShotObservationEvidenceDto';

/** MQTT domain events the renderer receives, with the payload each channel carries. */
export const mqttEventForwarding: EventForwardingRule[] = [
  {
    eventType: 'LaneConnected',
    event: 'laneConnected',
    extractPayload: (event) => ({ channel: event.channel }),
  },
  {
    eventType: 'MqttConnectionError',
    event: 'mqttConnectionError',
    extractPayload: (event) => ({ message: event.message }),
  },
  {
    eventType: 'MqttControlStateChanged',
    event: 'mqttControlStateChanged',
    extractPayload: (event) => event.snapshot,
  },
  {
    eventType: 'FiringWindowViolationDetected',
    event: 'firingWindowViolationDetected',
    extractPayload: (event) => toFiringWindowViolationDto(event.violation),
  },
  {
    eventType: 'ShotObservationEvidenceObserved',
    event: 'shotObservationEvidenceObserved',
    extractPayload: toShotObservationEvidenceDto,
  },
];
