// SPDX-License-Identifier: MIT
/** Runs operations in order while reporting each failure to its caller. */
export class SerialQueue {
  private tail = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** Waits for work submitted so far, including operations that failed. */
  settled(): Promise<void> {
    return this.tail;
  }
}
