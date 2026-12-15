import type { z } from 'zod';

import type { eventsContract } from '@/shared/ipc/contracts';

import type { EventMap, EventName } from '../events/EventBus';

type RendererEvents = (typeof eventsContract)['events'];

/** An event the renderer subscribes to, by its key in `eventsContract`. */
export type RendererEventName = keyof RendererEvents;

/** The payload main sends for a renderer event; preload parses it with the event's schema. */
export type RendererEventPayload<K extends RendererEventName> = z.input<RendererEvents[K]['schema']>;

/** Sends one renderer event, on its contract channel, to every window. */
export type SendRendererEvent = <K extends RendererEventName>(event: K, payload: RendererEventPayload<K>) => void;

/** Forwards one domain event as one renderer event; both types follow from `eventType` and `event`. */
interface EventForwardingRuleFor<N extends EventName, K extends RendererEventName> {
  readonly eventType: N;
  readonly event: K;
  extractPayload(event: EventMap[N]): RendererEventPayload<K>;
}

/** Forwarding that payload extraction cannot express, such as sending only the difference to the last event. */
export interface EventTransformer<N extends EventName = EventName> {
  forward(event: EventMap[N], send: SendRendererEvent): void;
  /** Drops state kept between events when forwarding stops. */
  cleanup?(): void;
}

interface TransformerForwardingRuleFor<N extends EventName> {
  readonly eventType: N;
  readonly transformer: EventTransformer<N>;
}

/**
 * Event forwarding rule.
 *
 * Modules declare how domain events map to renderer events; DomainEventForwarder processes them together.
 */
export type EventForwardingRule = {
  [N in EventName]: { [K in RendererEventName]: EventForwardingRuleFor<N, K> }[RendererEventName];
}[EventName];

/** Rules with an EventTransformer use transformer.forward() instead of extractPayload. */
export type TransformerForwardingRule = { [N in EventName]: TransformerForwardingRuleFor<N> }[EventName];
