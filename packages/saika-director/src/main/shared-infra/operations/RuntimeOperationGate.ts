// SPDX-License-Identifier: Apache-2.0
import { AsyncLocalStorage } from 'node:async_hooks';

interface GateOperation {
  readonly kind: 'control' | 'transition';
  running: boolean;
}

type Handler = (...args: never[]) => Promise<unknown>;

/**
 * Allows concurrent control operations between exclusive runtime transitions.
 *
 * Gate an operation at its outermost entry, such as an IPC handler or a command-bus handler. Code that
 * already runs inside a gate operation joins it instead of queueing again: a nested control runs at
 * once, because queueing it behind a later transition would wait for the transition, which itself waits
 * for the outer control. A transition cannot start inside a control for the same reason, so it rejects.
 */
export class RuntimeOperationGate {
  private transitionTail = Promise.resolve();
  private readonly activeControls = new Set<Promise<void>>();
  private readonly current = new AsyncLocalStorage<GateOperation>();

  readonly runTransition = <T>(operation: () => Promise<T>): Promise<T> => {
    const outer = this.runningOperation();
    if (outer?.kind === 'transition') return this.enter('transition', operation);
    if (outer) return Promise.reject(new Error('A runtime transition cannot start inside a control operation'));

    // Later controls wait for this transition. Waiting for them here would
    // deadlock, so capture only controls submitted before the transition.
    const precedingControls = [...this.activeControls];
    const result = this.transitionTail.then(async () => {
      await Promise.all(precedingControls);
      return this.enter('transition', operation);
    });
    this.transitionTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  readonly runControl = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = this.runningOperation()
      ? this.enter('control', operation)
      : this.transitionTail.then(() => this.enter('control', operation));
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.activeControls.add(tail);
    void tail.then(() => this.activeControls.delete(tail));
    return result;
  };

  /** Runs each handler as one control operation; apply it where the handlers are registered. */
  readonly controlled = <Handlers extends Record<string, Handler>>(handlers: Handlers): Handlers =>
    Object.fromEntries(
      Object.entries(handlers).map(([name, handler]) => [
        name,
        (...args: never[]) => this.runControl(() => handler(...args)),
      ]),
    ) as Handlers;

  /** The gate operation this code runs in, if it has not ended yet; work it left running joins no operation. */
  private runningOperation(): GateOperation | undefined {
    const operation = this.current.getStore();
    return operation?.running ? operation : undefined;
  }

  private async enter<T>(kind: GateOperation['kind'], operation: () => Promise<T>): Promise<T> {
    const scope: GateOperation = { kind, running: true };
    try {
      return await this.current.run(scope, operation);
    } finally {
      scope.running = false;
    }
  }
}
