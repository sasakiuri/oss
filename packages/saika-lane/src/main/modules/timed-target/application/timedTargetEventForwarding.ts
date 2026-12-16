// SPDX-License-Identifier: MIT
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

import { toTimedTargetStateDto } from '../toTimedTargetStateDto';

/** Timed target sequence changes the renderer shows. */
export const timedTargetEventForwarding: readonly EventForwardingRule[] = [
  {
    eventType: 'TimedTargetSequenceChanged',
    event: 'timedTargetSequenceChanged',
    extractPayload: (event) => toTimedTargetStateDto(event.state),
  },
];
