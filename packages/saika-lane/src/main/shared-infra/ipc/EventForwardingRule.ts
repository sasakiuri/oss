// SPDX-License-Identifier: Apache-2.0
/** How a module sends one of its domain events to the renderer. */

import type { z } from 'zod';

import type { EventMap, EventName } from '@/main/shared-infra/events/EventBus';
import type { eventsContract } from '@/shared/ipc/contracts';

type RendererEvents = (typeof eventsContract)['events'];

/** An event the renderer subscribes to, by its key in `eventsContract`. */
type RendererEventName = keyof RendererEvents;

/** The payload main sends for a renderer event; the preload bridge checks it against the event's schema. */
type RendererEventPayload<K extends RendererEventName> = z.input<RendererEvents[K]['schema']>;

interface EventForwardingRuleFor<N extends EventName, K extends RendererEventName> {
  readonly eventType: N;
  readonly event: K;
  extractPayload(event: EventMap[N]): RendererEventPayload<K>;
}

/**
 * Forwards one domain event as one renderer event; the payload types follow from `eventType` and `event`, and the
 * channel is the event's channel in `eventsContract`.
 */
export type EventForwardingRule = {
  [N in EventName]: { [K in RendererEventName]: EventForwardingRuleFor<N, K> }[RendererEventName];
}[EventName];
