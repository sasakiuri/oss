// SPDX-License-Identifier: Apache-2.0
import { SynchronousEventBus } from '@sasakiuri/saika-platform/event-bus';

import { getLogger } from '@/main/shared-infra/logging/createLogger';

import type { AnyDomainEvent, EventMap, EventName } from './EventBus';

import './coreEvents';

export interface IEventBus {
  emit(event: AnyDomainEvent): void;
  on<N extends EventName>(eventType: N, handler: (event: EventMap[N]) => void): () => void;
}

export class TypedEventBus extends SynchronousEventBus<EventMap> implements IEventBus {
  constructor() {
    super((error, event) => {
      getLogger().error(
        `Error in event handler for ${event.type}`,
        'domain',
        error instanceof Error ? { error: error.stack } : { error: String(error) },
      );
    });
  }

  /** Clear all listeners for testing. */
  clear(): void {
    this.clearListeners();
  }
}
