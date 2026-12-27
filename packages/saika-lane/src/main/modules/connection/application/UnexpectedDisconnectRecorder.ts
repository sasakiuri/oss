// SPDX-License-Identifier: Apache-2.0
import type { Connection } from '@/main/modules/connection/domain/Connection';
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { errorMessage } from '@/shared/errors/errorMessage';

/**
 * Holds the disconnected state of a target whose port closed unexpectedly.
 *
 * The state stays pending while the USB manager retries: an automatic
 * reconnect persists it together with the new connection, a failed retry or a
 * manual connect persists it and announces ConnectionLost, and a manual
 * disconnect discards it.
 */
export class UnexpectedDisconnectRecorder {
  private pending: Connection | null = null;

  constructor(
    private readonly connectionRepository: IConnectionRepository,
    private readonly eventBus: IEventBus,
  ) {}

  /** The port can close during the initial mode write, before it appears in storage. */
  record(connection: Connection): void {
    if (connection.isDisconnected) this.pending = connection;
  }

  /** Only the live port may consume a pending loss and announce its recovery. */
  async completeReconnect(reconnectedConnection: Connection, isCurrent: () => boolean): Promise<boolean> {
    // Another disconnection may have arrived while startup or a repository write was pending.
    if (!isCurrent()) return false;
    const disconnectedConnection = this.take();
    if (!disconnectedConnection) {
      return false;
    }

    await this.connectionRepository.save(disconnectedConnection);
    if (!isCurrent()) return false;
    await this.connectionRepository.save(reconnectedConnection);
    if (!isCurrent()) return false;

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
    if (this.pending?.id === connectionId) this.pending = null;
  }

  private take(): Connection | null {
    const pending = this.pending;
    this.pending = null;
    return pending;
  }

  private async finalize(): Promise<void> {
    const disconnectedConnection = this.take();
    if (!disconnectedConnection) {
      return;
    }

    await this.connectionRepository.save(disconnectedConnection);
    this.eventBus.emit({
      type: 'ConnectionLost',
      timestamp: Date.now(),
      aggregateId: disconnectedConnection.id,
      reason: 'USB device disconnected unexpectedly',
    });
  }
}
