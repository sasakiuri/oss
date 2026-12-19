import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import type { WindowManager } from '@/main/infrastructure/window/WindowManager';
import type { EventName } from '@/main/shared-infra/events/EventBus';
import type {
  EventForwardingRule,
  SendRendererEvent,
  TransformerForwardingRule,
  RendererEventName,
} from './EventForwardingRule';
import { rendererEventSender } from './rendererEvents';
import { Logger } from '@/shared/logging';

const logger = Logger.create('DomainEventForwarder');

/**
 * Data-driven domain event forwarding.
 *
 * Forwards domain events to IPC channels using rules collected from each module.
 *
 * Keeps forwarding declarations in their owning modules instead of a hard-coded central mapping.
 */
export class DomainEventForwarder {
  private unsubscribers: (() => void)[] = [];
  private started = false;

  constructor(
    private readonly eventBus: IEventBus,
    private readonly windowManager: Pick<WindowManager, 'broadcast'>,
    private readonly rules: (EventForwardingRule | TransformerForwardingRule)[],
  ) {}

  start(): void {
    if (this.started) {
      logger.warn('Already started. Ignoring duplicate start() call.');
      return;
    }
    this.started = true;

    const send = rendererEventSender(this.windowManager);
    for (const rule of this.rules) this.unsubscribers.push(this.subscribe(rule, send));
  }

  private subscribe<N extends EventName, K extends RendererEventName>(
    rule: EventForwardingRule<N, K> | TransformerForwardingRule<N>,
    send: SendRendererEvent,
  ): () => void {
    if ('transformer' in rule) {
      return this.eventBus.on(rule.eventType, (event) => rule.transformer.forward(event, send));
    }
    return this.eventBus.on(rule.eventType, (event) => send(rule.event, rule.extractPayload(event)));
  }

  stop(): void {
    this.started = false;
    this.unsubscribers.forEach((unsub) => unsub());
    this.unsubscribers = [];

    // Run optional transformer cleanup.
    for (const rule of this.rules) {
      if ('transformer' in rule) rule.transformer.cleanup?.();
    }
  }
}
