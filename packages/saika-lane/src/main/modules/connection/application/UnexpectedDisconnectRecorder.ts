// SPDX-License-Identifier: Apache-2.0
import type { Connection } from '@/main/modules/connection/domain/Connection';
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

interface PendingRecovery {
  /** The port the renderer and MQTT still know until a replacement is announced. */
  readonly originalId: string;
  /** Only a disconnect of the most recent port may cancel this recovery. */
  readonly latestId: string;
  readonly unsaved: Connection[];
}

/**
 * Holds the disconnected state of a target whose port closed unexpectedly.
 *
 * The state stays pending while the USB manager retries: an automatic
 * reconnect persists it together with the new connection, a failed retry or a
 * manual connect persists it and announces ConnectionLost, and a manual
 * disconnect discards it.
 */
export class UnexpectedDisconnectRecorder {
  private pending: PendingRecovery | null = null;

  constructor(
    private readonly connectionRepository: IConnectionRepository,
    private readonly eventBus: IEventBus,
    private readonly requireRunReady: () => Promise<void>,
  ) {}

  /** The port can close during the initial mode write, before it appears in storage. */
  record(connection: Connection): void {
    if (!connection.isDisconnected) return;
    const unsaved = this.pending?.unsaved ?? [];
    unsaved.push(connection);
    this.pending = {
      originalId: this.pending?.originalId ?? connection.id,
      latestId: connection.id,
      unsaved,
    };
  }

  /** Only the live port may consume a pending loss and announce its recovery. */
  async completeReconnect(reconnectedConnection: Connection, isCurrent: () => boolean): Promise<boolean> {
    // Manual connections already checked the run before opening their port.
    const pending = this.pending;
    if (!pending?.unsaved.length || !isCurrent()) return false;

    await this.requireRunReady();
    if (this.pending !== pending || !isCurrent()) return false;
    await this.saveLosses(pending);
    if (this.pending !== pending || !isCurrent()) return false;
    await this.connectionRepository.save(reconnectedConnection);
    if (this.pending !== pending || !isCurrent()) return false;

    this.pending = null;
    this.eventBus.emit({
      type: 'ConnectionEstablished',
      timestamp: Date.now(),
      aggregateId: reconnectedConnection.id,
      manufacturer: reconnectedConnection.manufacturer,
      portPath: reconnectedConnection.portPath,
      deviceId: reconnectedConnection.deviceId,
    });
    return true;
  }

  /** Finalizes the pending state before a manual connect; failures are logged. */
  async flushBeforeConnect(): Promise<void> {
    try {
      await this.finalize();
    } catch (err: unknown) {
      getLogger().warn('Failed to finalize pending unexpected USB disconnect before manual connect', 'main', {
        err: errorMessage(err),
      });
    }
  }

  /** Finalizes the pending state once automatic reconnection gave up; failures are logged. */
  async flushAfterReconnectFailure(): Promise<void> {
    try {
      await this.finalize();
    } catch (err: unknown) {
      getLogger().warn('Failed to finalize unexpected USB disconnect', 'main', {
        err: errorMessage(err),
      });
    }
  }

  /** A manual disconnect cancels only its own pending loss. */
  discard(connectionId: string): void {
    if (this.pending?.latestId === connectionId) this.pending = null;
  }

  private async saveLosses(pending: PendingRecovery): Promise<void> {
    // A new loss while saving starts a separate batch with the same original ID.
    const failures: unknown[] = [];
    for (const connection of pending.unsaved.splice(0)) {
      try {
        await this.connectionRepository.save(connection);
      } catch (err) {
        // Each closed port has its own history entry. Still try to persist the rest.
        failures.push(err);
      }
    }
    if (failures.length) throw failures[0];
  }

  private async finalize(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;

    try {
      await this.saveLosses(pending);
    } finally {
      // Even without writable history, the renderer and broker must stop showing this port as live.
      this.eventBus.emit({
        type: 'ConnectionLost',
        timestamp: Date.now(),
        aggregateId: pending.originalId,
        reason: 'USB device disconnected unexpectedly',
      });
    }
  }
}
