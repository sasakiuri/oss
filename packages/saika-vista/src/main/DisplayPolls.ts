// SPDX-License-Identifier: Apache-2.0
import { messageOf } from './document';

interface Poll {
  key: `source:${string}` | `peer:${string}`;
  run(): Promise<void>;
}

/** A slow source or display PC can outlive a round without delaying the other requests. */
export class DisplayPolls {
  private readonly active = new Map<Poll['key'], Promise<void>>();
  private readonly failures = new Map<Poll['key'] | 'round', string>();

  pending(): Iterable<Promise<void>> {
    return this.active.values();
  }

  errors(): Iterable<string> {
    return this.failures.values();
  }

  failRound(error: unknown): void {
    this.failures.set('round', messageOf(error));
  }

  startRound(tasks: readonly Poll[]): void {
    // Keep each request's error until it succeeds or is no longer configured.
    if (this.failures.size) {
      const configured = new Set<string>(tasks.map((task) => task.key));
      for (const key of this.failures.keys()) {
        if (!configured.has(key)) this.failures.delete(key);
      }
    }

    for (const task of tasks) {
      if (this.active.has(task.key)) continue;
      const pending = task
        .run()
        .then(
          () => {
            this.failures.delete(task.key);
          },
          (error) => {
            this.failures.set(task.key, messageOf(error));
          },
        )
        .finally(() => {
          this.active.delete(task.key);
        });
      this.active.set(task.key, pending);
    }
  }
}
