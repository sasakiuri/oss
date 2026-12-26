// SPDX-License-Identifier: Apache-2.0
/** Forwards domain events to the renderer by the modules' rules, on the channels in eventsContract. */

import type { BrowserWindow } from 'electron';

import type { AnyDomainEvent } from '@/main/shared-infra/events/EventBus';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { eventsContract } from '@/shared/ipc/contracts';

import type { EventForwardingRule } from './EventForwardingRule';

export class ContractEventForwarder {
  private readonly unsubscribers: (() => void)[] = [];

  constructor(
    private readonly eventBus: IEventBus,
    private readonly mainWindow: BrowserWindow,
    private readonly rules: readonly EventForwardingRule[],
  ) {}

  start(): void {
    for (const rule of this.rules) this.unsubscribers.push(this.forward(rule));
  }

  stop(): void {
    this.unsubscribers.forEach((unsub) => unsub());
    this.unsubscribers.length = 0;
  }

  /**
   * Forwards one domain event; the payload type is the event's contract schema, which the preload bridge enforces.
   * The bus delivers only events of the rule's type, which is the type its payload extraction accepts.
   */
  private forward(rule: EventForwardingRule): () => void {
    const channel = eventsContract.channels[rule.event];
    const extractPayload = rule.extractPayload.bind(rule) as (event: AnyDomainEvent) => unknown;
    return this.eventBus.on(rule.eventType, (event: AnyDomainEvent) => {
      if (!this.mainWindow.isDestroyed()) {
        this.mainWindow.webContents.send(channel, extractPayload(event));
      }
    });
  }
}
