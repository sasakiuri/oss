// SPDX-License-Identifier: Apache-2.0

/** Events are keyed by their discriminator. Applications define their own payloads and report listener failures. */
export class SynchronousEventBus<Events extends { [Name in keyof Events]: { readonly type: Name } }> {
  private readonly listeners = new Map<PropertyKey, Set<(event: Events[keyof Events]) => void>>();

  constructor(private readonly reportError: (error: unknown, event: Events[keyof Events]) => void) {}

  emit(event: Events[keyof Events]): void {
    const handlers = this.listeners.get(event.type);
    if (!handlers) return;

    // Iterate the live Set: a callback can unsubscribe a later listener before its turn.
    for (const handler of handlers) {
      try {
        handler(event);
      } catch (error) {
        this.reportError(error, event);
      }
    }
  }

  on<Name extends keyof Events>(name: Name, handler: (event: Events[Name]) => void): () => void;
  on(name: keyof Events, handler: (event: Events[keyof Events]) => void): () => void {
    let handlers = this.listeners.get(name);
    if (!handlers) {
      handlers = new Set();
      this.listeners.set(name, handlers);
    }
    handlers.add(handler);
    return () => {
      this.listeners.get(name)?.delete(handler);
    };
  }

  protected clearListeners(): void {
    this.listeners.clear();
  }
}
