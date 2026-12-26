// SPDX-License-Identifier: Apache-2.0
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

type ControlLane = MqttControlSnapshotDto['lanes'][number];

/** How one kind of Lane signal is read from MQTT control snapshots. */
export interface LaneSignalReading<T extends { readonly signalId: string }> {
  /** The lane's signal of this kind, or null when it carries none. */
  read(lane: ControlLane): T | null;
  /** The fields a signal must keep after it is first seen. */
  fingerprint(value: T): string;
  /** A copy that callers cannot change. */
  freeze(value: T): T;
  /** The error message for a signal whose fixed fields changed. */
  changed(signalId: string): string;
}

/**
 * In-process inbox of Lane signals populated through the MQTT control-state event boundary. A signal keeps the
 * fields it was first seen with; only the rest, such as its status, follow later snapshots.
 */
export class ObservedLaneSignalInbox<T extends { readonly signalId: string }> {
  private readonly snapshots = new Map<string, T>();

  constructor(private readonly reading: LaneSignalReading<T>) {}

  /**
   * Records the signals of every lane. A signal whose fixed fields changed keeps its first snapshot; the other
   * lanes are still recorded, and the change is reported afterwards.
   */
  observe(snapshot: MqttControlSnapshotDto): void {
    const changed: string[] = [];
    for (const lane of snapshot.lanes) {
      const observed = this.reading.read(lane);
      if (!observed) continue;
      const existing = this.snapshots.get(observed.signalId);
      if (existing && this.reading.fingerprint(existing) !== this.reading.fingerprint(observed))
        changed.push(this.reading.changed(observed.signalId));
      else this.snapshots.set(observed.signalId, this.reading.freeze(observed));
    }
    if (changed.length) throw new Error(changed.join(' '));
  }

  find(signalId: string): T | null {
    const value = this.snapshots.get(signalId);
    return value ? this.reading.freeze(value) : null;
  }

  values(): T[] {
    return [...this.snapshots.values()].map((value) => this.reading.freeze(value));
  }
}
