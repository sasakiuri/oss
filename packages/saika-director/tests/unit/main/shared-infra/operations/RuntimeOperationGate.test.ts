// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { RuntimeOperationGate } from '@/main/shared-infra/operations/RuntimeOperationGate';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}

describe('RuntimeOperationGate', () => {
  it('lets independent control operations proceed concurrently', async () => {
    const gate = new RuntimeOperationGate();
    const barrier = deferred();
    const first = gate.runControl(() => barrier.promise);
    await expect(gate.runControl(async () => 'second')).resolves.toBe('second');
    barrier.resolve();
    await first;
  });

  it('waits for earlier controls and blocks later controls until the runtime transition completes', async () => {
    const gate = new RuntimeOperationGate();
    const controlBarrier = deferred();
    const transitionBarrier = deferred();
    const control = gate.runControl(() => controlBarrier.promise);
    const transitionStarted = deferred();
    const transitionOperation = vi.fn(() => {
      transitionStarted.resolve();
      return transitionBarrier.promise;
    });
    const transition = gate.runTransition(transitionOperation);
    const laterOperation = vi.fn(async () => 'later');
    const later = gate.runControl(laterOperation);
    await Promise.resolve();
    expect(transitionOperation).not.toHaveBeenCalled();
    expect(laterOperation).not.toHaveBeenCalled();
    controlBarrier.resolve();
    await control;
    await transitionStarted.promise;
    expect(laterOperation).not.toHaveBeenCalled();
    transitionBarrier.resolve();
    await transition;
    await expect(later).resolves.toBe('later');
  });

  it('preserves submission order across alternating runtime and control operations', async () => {
    const gate = new RuntimeOperationGate();
    const order: string[] = [];
    const tasks = [
      gate.runTransition(async () => {
        order.push('connect');
      }),
      gate.runControl(async () => {
        order.push('command');
      }),
      gate.runTransition(async () => {
        order.push('switch-broker');
      }),
      gate.runControl(async () => {
        order.push('next-command');
      }),
      gate.runTransition(async () => {
        order.push('shutdown');
      }),
    ];
    await Promise.all(tasks);
    expect(order).toEqual(['connect', 'command', 'switch-broker', 'next-command', 'shutdown']);
  });

  it('propagates operation failures while allowing subsequent transitions and controls', async () => {
    const gate = new RuntimeOperationGate();
    const failedControl = gate.runControl(async () => {
      throw new Error('control failed');
    });
    const failedTransition = gate.runTransition(async () => {
      throw new Error('transition failed');
    });
    const recovered = gate.runControl(async () => 'recovered');
    await expect(failedControl).rejects.toThrow('control failed');
    await expect(failedTransition).rejects.toThrow('transition failed');
    await expect(recovered).resolves.toBe('recovered');
    await expect(gate.runTransition(async () => 'shutdown')).resolves.toBe('shutdown');
  });

  it('runs a control nested in another control at once, even with a transition queued in between', async () => {
    const gate = new RuntimeOperationGate();
    const outerStarted = deferred();
    const queuedTransition = deferred();
    const order: string[] = [];
    const outer = gate.runControl(async () => {
      outerStarted.resolve();
      await queuedTransition.promise;
      order.push('outer');
      return gate.runControl(async () => {
        order.push('nested');
        return 'nested result';
      });
    });
    await outerStarted.promise;
    const transition = gate.runTransition(async () => {
      order.push('transition');
    });
    queuedTransition.resolve();

    await expect(outer).resolves.toBe('nested result');
    await transition;
    expect(order).toEqual(['outer', 'nested', 'transition']);
  });

  it('joins a nested transition to the running transition and refuses one inside a control', async () => {
    const gate = new RuntimeOperationGate();
    await expect(gate.runTransition(() => gate.runTransition(async () => 'joined'))).resolves.toBe('joined');
    await expect(gate.runControl(() => gate.runTransition(async () => 'never'))).rejects.toThrow(
      'A runtime transition cannot start inside a control operation',
    );
    await expect(gate.runTransition(async () => 'later')).resolves.toBe('later');
  });

  it('queues work that a finished control left running', async () => {
    const gate = new RuntimeOperationGate();
    const leftRunning = deferred();
    let detached: Promise<string> | undefined;
    await gate.runControl(async () => {
      detached = leftRunning.promise.then(() => gate.runControl(async () => 'queued'));
    });
    const transitionBarrier = deferred();
    const transition = gate.runTransition(() => transitionBarrier.promise);
    leftRunning.resolve();
    await Promise.resolve();
    let detachedSettled = false;
    void detached!.then(() => {
      detachedSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(detachedSettled).toBe(false);

    transitionBarrier.resolve();
    await transition;
    await expect(detached).resolves.toBe('queued');
  });

  it('wraps each handler as a control operation with the same arguments', async () => {
    const gate = new RuntimeOperationGate();
    const transitionBarrier = deferred();
    const transition = gate.runTransition(() => transitionBarrier.promise);
    const handler = vi.fn(async (input: { value: number }) => input.value * 2);
    const handlers = gate.controlled({ double: handler });

    const doubled = handlers.double({ value: 21 });
    await Promise.resolve();
    expect(handler).not.toHaveBeenCalled();
    transitionBarrier.resolve();
    await transition;
    await expect(doubled).resolves.toBe(42);
    expect(handler).toHaveBeenCalledWith({ value: 21 });
  });
});
