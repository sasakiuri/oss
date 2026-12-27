// SPDX-License-Identifier: Apache-2.0

type Handler<Event> = (event: Event) => void;

/** Events are keyed by their discriminator. Applications define their own payloads and report listener failures. */
export class SynchronousEventBus<Events extends { [Name in keyof Events]: { readonly type: Name } }> {
  private readonly listeners = new Map<PropertyKey, Map<Handler<Events[keyof Events]>, () => void>>();

  constructor(private readonly reportError: (error: unknown, event: Events[keyof Events]) => void) {}

  emit(event: Events[keyof Events]): void {
    const handlers = this.listeners.get(event.type);
    if (!handlers) return;

    // Observe additions and removals, but a re-registration must not repeat this emission.
    const delivered = new Set<Handler<Events[keyof Events]>>();
    for (const handler of handlers.keys()) {
      if (delivered.has(handler)) continue;
      delivered.add(handler);
      try {
        handler(event);
      } catch (error) {
        this.reportError(error, event);
      }
    }
  }

  on<Name extends keyof Events>(name: Name, handler: Handler<Events[Name]>): () => void;
  on(name: keyof Events, handler: Handler<Events[keyof Events]>): () => void {
    let handlers = this.listeners.get(name);
    if (!handlers) {
      handlers = new Map();
      this.listeners.set(name, handlers);
    }
    const existing = handlers.get(handler);
    if (existing) return existing;
    const unsubscribe = () => {
      if (handlers.get(handler) === unsubscribe) handlers.delete(handler);
    };
    handlers.set(handler, unsubscribe);
    return unsubscribe;
  }

  protected clearListeners(): void {
    for (const handlers of this.listeners.values()) handlers.clear();
    this.listeners.clear();
  }
}
