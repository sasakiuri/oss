// SPDX-License-Identifier: Apache-2.0
import { SynchronousEventBus } from '@sasakiuri/saika-platform/event-bus';
import type { AnyDomainEvent, EventMap, EventName } from './EventBus';
import { Logger } from '@/shared/logging';

export interface IEventBus {
  emit(event: AnyDomainEvent): void;
  on<N extends EventName>(eventType: N, handler: (event: EventMap[N]) => void): () => void;
}

const logger = Logger.create('EventBus');

export class TypedEventBus extends SynchronousEventBus<EventMap> implements IEventBus {
  constructor() {
    super((error, event) => {
      logger.logError('Error in event handler', error, { eventType: event.type });
    });
  }
}
