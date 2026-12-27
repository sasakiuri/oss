// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const warn = vi.fn();
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));

import { UnexpectedDisconnectRecorder } from '@/main/modules/connection/application/UnexpectedDisconnectRecorder';
import { Connection } from '@/main/modules/connection/domain/Connection';
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { createMockConnectionRepository, createMockEventBus } from '../../../../helpers/mockDependencies';

function connection(portPath: string): Connection {
  return Connection.create({
    manufacturer: TargetManufacturer.kohto(),
    portPath,
    baudRate: 9600,
    deviceId: 'MT201',
  }).connect();
}

const DISCONNECTED = expect.objectContaining({ value: 'DISCONNECTED' });

describe('UnexpectedDisconnectRecorder', () => {
  let connectionRepository: IConnectionRepository;
  let eventBus: IEventBus;
  let recorder: UnexpectedDisconnectRecorder;
  let active: Connection;
  const requireRunReady = vi.fn<() => Promise<void>>();

  beforeEach(() => {
    warn.mockClear();
    connectionRepository = createMockConnectionRepository();
    eventBus = createMockEventBus();
    requireRunReady.mockReset().mockResolvedValue(undefined);
    recorder = new UnexpectedDisconnectRecorder(connectionRepository, eventBus, requireRunReady);
    active = connection('/dev/ttyUSB0');
  });

  const emittedTypes = (): string[] => vi.mocked(eventBus.emit).mock.calls.map(([event]) => event.type);

  describe('flushBeforeConnect()', () => {
    it('persists the captured disconnected state and announces ConnectionLost', async () => {
      recorder.record(active.disconnect());
      await recorder.flushBeforeConnect();

      expect(connectionRepository.save).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: active.id, status: DISCONNECTED }),
      );
      expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith({
        type: 'ConnectionLost',
        timestamp: expect.any(Number),
        aggregateId: active.id,
        reason: 'USB device disconnected unexpectedly',
      });
    });

    it('does nothing without an unexpected disconnect', async () => {
      await recorder.flushBeforeConnect();

      expect(connectionRepository.findActive).not.toHaveBeenCalled();
      expect(connectionRepository.save).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('finalizes a disconnect only once', async () => {
      recorder.record(active.disconnect());
      await recorder.flushBeforeConnect();
      await recorder.flushBeforeConnect();

      expect(connectionRepository.save).toHaveBeenCalledTimes(1);
    });

    it('reports the lost port even if its history cannot be saved before a manual connect', async () => {
      vi.mocked(connectionRepository.save).mockRejectedValueOnce(new Error('disk full'));
      recorder.record(active.disconnect());

      await expect(recorder.flushBeforeConnect()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        'Failed to finalize pending unexpected USB disconnect before manual connect',
        'main',
        { err: 'disk full' },
      );
      expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'ConnectionLost', aggregateId: active.id }),
      );
    });
  });

  describe('record()', () => {
    it('preserves the timestamp and last error from the port even when the active record is unavailable', async () => {
      const loss = active.setError('cable removed').disconnect();
      vi.mocked(connectionRepository.findActive).mockRejectedValue(new Error('db closed'));
      recorder.record(loss);
      await recorder.flushBeforeConnect();

      expect(connectionRepository.findActive).not.toHaveBeenCalled();
      expect(connectionRepository.save).toHaveBeenCalledExactlyOnceWith(loss);
    });

    it('does not consume or replace a pending loss with a connected port', async () => {
      const loss = active.disconnect();
      recorder.record(loss);
      recorder.record(connection('/dev/ttyUSB1'));
      await recorder.flushBeforeConnect();
      expect(connectionRepository.save).toHaveBeenCalledExactlyOnceWith(loss);
    });
  });

  describe('flushAfterReconnectFailure()', () => {
    it('stores every closed port but announces the one the renderer and broker still display', async () => {
      const original = active.disconnect();
      const shortLived = connection('/dev/ttyUSB1').setError('closed during startup').disconnect();
      recorder.record(original);
      recorder.record(shortLived);
      recorder.discard(original.id);
      await recorder.flushAfterReconnectFailure();

      expect(vi.mocked(connectionRepository.save).mock.calls).toEqual([[original], [shortLived]]);
      expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'ConnectionLost', aggregateId: original.id }),
      );
    });

    it('persists the captured state and announces ConnectionLost', async () => {
      recorder.record(active.disconnect());
      await recorder.flushAfterReconnectFailure();

      expect(connectionRepository.save).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: active.id, status: DISCONNECTED }),
      );
      expect(emittedTypes()).toEqual(['ConnectionLost']);
    });

    it('reports failed recovery once and still attempts later history writes after a save error', async () => {
      vi.mocked(connectionRepository.save).mockRejectedValueOnce(new Error('disk full'));
      const loss = active.disconnect();
      const laterLoss = connection('/dev/ttyUSB1').disconnect();
      recorder.record(loss);
      recorder.record(laterLoss);

      await expect(recorder.flushAfterReconnectFailure()).resolves.toBeUndefined();
      await recorder.flushBeforeConnect();
      expect(warn).toHaveBeenCalledWith('Failed to finalize unexpected USB disconnect', 'main', { err: 'disk full' });
      expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'ConnectionLost', aggregateId: active.id }),
      );
      expect(vi.mocked(connectionRepository.save).mock.calls).toEqual([[loss], [laterLoss]]);
    });
  });

  describe('discard()', () => {
    it('retains a pending loss when a different connection was cancelled', async () => {
      const loss = active.disconnect();
      recorder.record(loss);
      recorder.discard('previous');
      await recorder.flushAfterReconnectFailure();
      expect(connectionRepository.save).toHaveBeenCalledExactlyOnceWith(loss);
    });

    it('drops the captured state without persisting it', async () => {
      recorder.record(active.disconnect());
      recorder.discard(active.id);
      await recorder.flushAfterReconnectFailure();

      expect(connectionRepository.save).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });
  });

  describe('completeReconnect()', () => {
    it('keeps the original loss available to finalize when the saved run cannot be read', async () => {
      const loss = active.disconnect();
      recorder.record(loss);
      requireRunReady.mockRejectedValueOnce(new Error('Saved run unavailable'));

      await expect(recorder.completeReconnect(connection('/dev/ttyUSB1'), () => true)).rejects.toThrow(
        'Saved run unavailable',
      );
      expect(connectionRepository.save).not.toHaveBeenCalled();
      await recorder.flushAfterReconnectFailure();
      expect(connectionRepository.save).toHaveBeenCalledExactlyOnceWith(loss);
      expect(emittedTypes()).toEqual(['ConnectionLost']);
    });

    it('preserves both losses for the live retry if a port closes during the readiness check', async () => {
      const first = active.disconnect();
      const retry = connection('/dev/ttyUSB1');
      const second = retry.disconnect();
      const current = connection('/dev/ttyUSB2');
      recorder.record(first);
      requireRunReady.mockImplementationOnce(async () => recorder.record(second));
      await expect(recorder.completeReconnect(retry, () => true)).resolves.toBe(false);
      expect(connectionRepository.save).not.toHaveBeenCalled();
      await expect(recorder.completeReconnect(current, () => true)).resolves.toBe(true);
      expect(vi.mocked(connectionRepository.save).mock.calls).toEqual([[first], [second], [current]]);
      expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'ConnectionEstablished', aggregateId: current.id }),
      );
    });

    it.each([1, 2])('does not announce a replacement cancelled during save %i', async (index) => {
      const recovered = connection('/dev/ttyUSB1');
      const loss = active.disconnect();
      recorder.record(loss);
      const save = vi.mocked(connectionRepository.save);
      await expect(recorder.completeReconnect(recovered, () => save.mock.calls.length < index)).resolves.toBe(false);
      expect(save.mock.calls).toEqual([[loss], [recovered]].slice(0, index));
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it.each([1, 2])('stops when the port closes during save %i and keeps its new loss', async (index) => {
      const recovered = connection('/dev/ttyUSB1');
      const firstLoss = active.disconnect();
      const nextLoss = recovered.disconnect();
      recorder.record(firstLoss);
      let current = true;
      const save = vi.mocked(connectionRepository.save);
      save.mockImplementation(async () => {
        if (save.mock.calls.length === index) {
          current = false;
          recorder.record(nextLoss);
        }
      });

      await expect(recorder.completeReconnect(recovered, () => current)).resolves.toBe(false);
      expect(save.mock.calls).toEqual([[firstLoss], [recovered]].slice(0, index));
      expect(eventBus.emit).not.toHaveBeenCalled();

      await recorder.flushAfterReconnectFailure();
      expect(save).toHaveBeenLastCalledWith(nextLoss);
      expect(save).toHaveBeenCalledTimes(index + 1);
      expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ type: 'ConnectionLost', aggregateId: active.id }),
      );
    });

    it('starts a new loss after a recovery was actually announced', async () => {
      const recovered = connection('/dev/ttyUSB1');
      recorder.record(active.disconnect());
      await recorder.completeReconnect(recovered, () => true);
      recorder.record(recovered.disconnect());
      await recorder.flushAfterReconnectFailure();

      expect(emittedTypes()).toEqual(['ConnectionEstablished', 'ConnectionLost']);
      expect(eventBus.emit).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'ConnectionLost', aggregateId: recovered.id }),
      );
    });

    it('persists the disconnected state, then the new connection, and re-announces ConnectionEstablished', async () => {
      const reconnected = connection('/dev/ttyUSB1');
      recorder.record(active.disconnect());

      await expect(recorder.completeReconnect(reconnected, () => true)).resolves.toBe(true);

      expect(vi.mocked(connectionRepository.save).mock.calls).toEqual([
        [expect.objectContaining({ id: active.id, status: DISCONNECTED })],
        [reconnected],
      ]);
      expect(eventBus.emit).toHaveBeenCalledExactlyOnceWith({
        type: 'ConnectionEstablished',
        timestamp: expect.any(Number),
        aggregateId: reconnected.id,
        manufacturer: reconnected.manufacturer,
        portPath: '/dev/ttyUSB1',
        deviceId: 'MT201',
      });
    });

    it('returns false and persists nothing without an unexpected disconnect', async () => {
      await expect(recorder.completeReconnect(connection('/dev/ttyUSB1'), () => true)).resolves.toBe(false);

      expect(requireRunReady).not.toHaveBeenCalled();
      expect(connectionRepository.save).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it('consumes the captured state', async () => {
      recorder.record(active.disconnect());
      await recorder.completeReconnect(connection('/dev/ttyUSB1'), () => true);
      await recorder.flushAfterReconnectFailure();

      expect(emittedTypes()).toEqual(['ConnectionEstablished']);
    });

    it('rejects when persisting fails', async () => {
      vi.mocked(connectionRepository.save).mockRejectedValueOnce(new Error('disk full'));
      recorder.record(active.disconnect());

      await expect(recorder.completeReconnect(connection('/dev/ttyUSB1'), () => true)).rejects.toThrow('disk full');
    });
  });
});
