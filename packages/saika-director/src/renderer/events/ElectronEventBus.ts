import type { EventBus, EventName, EventHandler } from './EventBus';
import { Logger } from '@/shared/logging';

const logger = Logger.create('ElectronEventBus');

/** Keep each subscription paired with its own event payload when indexing the preload bridge. */
type Subscriptions = { [E in EventName]: (handler: EventHandler<E>) => () => void };

/** Subscribes through the preload bridge; each returned unsubscribe releases its listener once. */
export class ElectronEventBus implements EventBus {
  private nextId = 0;

  subscribe<E extends EventName>(event: E, handler: EventHandler<E>): () => void {
    const subscriptionKey = `${event}:${this.nextId++}`;

    const subscriptions: Subscriptions = window.electronAPI.on;
    const ipcUnsubscribe = subscriptions[event](handler);

    logger.debug(`Subscribed to "${event}" (key=${subscriptionKey})`);

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;

      ipcUnsubscribe();
      logger.debug(`Unsubscribed from "${event}" (key=${subscriptionKey})`);
    };
  }
}
