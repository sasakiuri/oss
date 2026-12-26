// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { channel } from 'node:diagnostics_channel';

const choices = channel('saika.office.register.dispatch');

/** Keep one pending frame of each kind per directed route. The ledger backs record retries. */
export class VenueDataDispatch {
  #notices = new Map();
  #records = new Map();
  #noticesLeft = 3;

  constructor(send) {
    this.send = send;
  }

  offer(kind, frame) {
    const queue = kind === 'notice' ? this.#notices : this.#records;
    if (kind === 'record' && queue.has(frame.channel)) return false;
    queue.set(frame.channel, frame);
    return true;
  }

  drain() {
    if (!this.#notices.size && !this.#records.size) return false;
    const both = this.#notices.size && this.#records.size;
    const notice = this.#notices.size && (!this.#records.size || this.#noticesLeft > 0);
    const queue = notice ? this.#notices : this.#records;
    const frame = queue.values().next().value;
    if (choices.hasSubscribers) {
      choices.publish({
        kind: notice ? 'notice' : 'record',
        route: frame.channel,
        noticesReady: this.#notices.size,
        recordsReady: this.#records.size,
      });
    }
    queue.delete(frame.channel);
    this.#noticesLeft = both && notice ? this.#noticesLeft - 1 : 3;
    this.send(frame);
    return true;
  }

  clear() {
    this.#notices.clear();
    this.#records.clear();
    this.#noticesLeft = 3;
  }
}
