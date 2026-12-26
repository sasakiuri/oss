// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ShotData } from '@/main/modules/connection/domain/ShotData';
import type { USBConnectionManager } from '@/main/modules/connection/infra/usb/USBConnectionManager';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { DEVICE_DEFINITIONS } from '@/shared/target/targetDevices';

import { flushPromises } from '../../../../../helpers/flushPromises';
import { createTargetConnection } from '../../../../../helpers/targetConnection';

type Listener = (...args: unknown[]) => void;

interface FakePort {
  readonly path: string;
  readonly written: Buffer[];
  readonly readable: Buffer[];
  isOpen: boolean;
  emit(event: string, ...args: unknown[]): void;
}

const { ports } = vi.hoisted(() => ({ ports: [] as FakePort[] }));

vi.mock('serialport', () => {
  class SerialPort implements FakePort {
    readonly path: string;
    readonly written: Buffer[] = [];
    readonly readable: Buffer[] = [];
    isOpen = false;
    opening = false;
    closing = false;
    private readonly listeners = new Map<string, Listener[]>();

    constructor(options: { path: string }) {
      this.path = options.path;
      ports.push(this);
    }

    on(event: string, listener: Listener): this {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
      return this;
    }

    once(event: string, listener: Listener): this {
      const wrapped: Listener = (...args) => {
        this.removeListener(event, wrapped);
        listener(...args);
      };
      return this.on(event, wrapped);
    }

    removeListener(event: string, listener: Listener): this {
      this.listeners.set(
        event,
        (this.listeners.get(event) ?? []).filter((candidate) => candidate !== listener),
      );
      return this;
    }

    removeAllListeners(event?: string): this {
      if (event === undefined) this.listeners.clear();
      else this.listeners.delete(event);
      return this;
    }

    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) listener(...args);
    }

    open(callback: (error: Error | null) => void): void {
      queueMicrotask(() => {
        this.isOpen = true;
        this.emit('open');
        callback(null);
      });
    }

    close(callback: (error: Error | null) => void): void {
      this.isOpen = false;
      callback(null);
    }

    write(data: Buffer, callback: (error: Error | null) => void): boolean {
      this.written.push(Buffer.from(data));
      callback(null);
      return true;
    }

    drain(callback: (error: Error | null) => void): void {
      callback(null);
    }

    set(_options: unknown, callback: (error: Error | null) => void): void {
      callback(null);
    }

    read(): Buffer | null {
      return this.readable.shift() ?? null;
    }
  }

  return { SerialPort };
});

vi.mock('electron', () => ({ app: { isPackaged: false } }));

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), isLevelEnabled: () => false }),
}));

const MANUFACTURERS = {
  KOHTO: TargetManufacturer.kohto(),
  SIUS: TargetManufacturer.sius(),
  MEYTON: TargetManufacturer.meyton(),
  DISAG: TargetManufacturer.disag(),
  CUSTOM: TargetManufacturer.custom(),
} as const;

let manager: USBConnectionManager;

beforeEach(() => {
  ports.length = 0;
  manager = createTargetConnection();
});

afterEach(async () => {
  vi.useRealTimers();
  await manager.disconnect();
});

describe('device profiles a connection accepts', () => {
  // An accepted profile opens its port; the test then cancels the pending attempt.
  const opens = { openedPorts: 1, code: 'CONNECTION_FAILED' };
  const rejects = { openedPorts: 0, code: 'INVALID_TARGET' };

  // Each device is checked with its own manufacturer and a competition in its first discipline.
  const profiles: ReadonlyArray<readonly [keyof typeof MANUFACTURERS, string | undefined, typeof opens]> = [
    ['KOHTO', 'MT201', opens],
    ['KOHTO', 'BPT216', opens],
    ['KOHTO', 'BP216', opens],
    ['KOHTO', 'BPT216_RS232', opens],
    ['SIUS', 'HS10', rejects],
    ['SIUS', 'HS25', rejects],
    ['MEYTON', 'MEYTON_DEFAULT', rejects],
    ['DISAG', 'DISAG_DEFAULT', rejects],
    ['DISAG', 'DISAG_KT_RDT_ZIE_1_RIFLE', opens],
    ['DISAG', 'DISAG_KT_RDT_ZIE_1_PISTOL', opens],
    ['CUSTOM', 'CUSTOM', rejects],
    ['KOHTO', undefined, opens],
    ['SIUS', undefined, rejects],
    ['MEYTON', undefined, rejects],
    ['DISAG', undefined, rejects],
    ['CUSTOM', undefined, rejects],
    ['KOHTO', 'unknown-model', rejects],
    ['SIUS', 'MT201', rejects],
    ['DISAG', 'MT201', rejects],
    ['CUSTOM', 'BPT216', rejects],
    ['KOHTO', 'DISAG_KT_RDT_ZIE_1_RIFLE', rejects],
  ];

  it('lists every device id and alias', () => {
    const listed = new Set(profiles.map(([, deviceId]) => deviceId));
    for (const definition of DEVICE_DEFINITIONS) {
      for (const deviceId of [definition.id, ...(definition.aliases ?? [])]) expect(listed).toContain(deviceId);
    }
  });

  it.each(profiles)('%s / %s: %j', async (manufacturer, deviceId, outcome) => {
    const definition = DEVICE_DEFINITIONS.find(
      (candidate) => candidate.id === deviceId || candidate.aliases?.includes(deviceId ?? ''),
    );
    const discipline = Discipline.fromValue(definition?.supportedDisciplines[0] ?? 'BEAM_RIFLE_10M');
    manager.setSessionContextProvider(() => ({ discipline, mode: Mode.sighting() }));

    const attempt = manager.connect({
      portName: 'COM3',
      manufacturer: MANUFACTURERS[manufacturer],
      ...(deviceId === undefined ? {} : { deviceId }),
    });
    const settled = attempt.then(
      () => null,
      (error: unknown) => error as { code?: string },
    );
    const openedPorts = ports.length;
    await manager.disconnect();

    expect({ openedPorts, code: (await settled)?.code }).toEqual(outcome);
  });
});

describe('MT-201 line stream', () => {
  const start = new Date('2026-12-16T09:00:00.000Z').getTime();
  let port: FakePort;
  let shots: ShotData[];
  let errors: Array<{ error: Error; recoverable: boolean }>;
  let sounds: number;

  async function connect(deviceId: string | undefined = 'MT201'): Promise<void> {
    manager.setSessionContextProvider(() => ({ discipline: Discipline.beamRifle10m(), mode: Mode.sighting() }));
    manager.setOnShotDetected(() => {
      sounds += 1;
    });
    manager.on('data', (shot) => shots.push(shot));
    manager.on('error', (error) => errors.push(error));
    await manager.connect({
      portName: 'COM3',
      manufacturer: TargetManufacturer.kohto(),
      ...(deviceId === undefined ? {} : { deviceId }),
    });
    port = ports.at(-1)!;
  }

  function receive(chunk: string | Buffer, atMs: number): void {
    vi.setSystemTime(start + atMs);
    port.emit('data', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf-8'));
  }

  const raws = (): string[] => shots.map((shot) => shot.raw!.toString('utf-8'));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    shots = [];
    errors = [];
    sounds = 0;
  });

  it.each([
    ['the MT201 profile', 'MT201'],
    ['a Kohto profile saved without a device ID', undefined],
  ])('delivers each LF-terminated line of %s as one frame', async (_profile, deviceId) => {
    await connect(deviceId);

    receive('R 9.7 02', 0);
    expect(shots).toEqual([]);
    receive('50 FF5F 70\r\n\r\n   \nS10.5 00D0 FFC8 71\nR10.9 0000', 100);
    expect(raws()).toEqual(['R 9.7 0250 FF5F 70\r', 'S10.5 00D0 FFC8 71']);
    receive(' 0000 00\n', 200);
    await manager.sendMode(Mode.match());

    expect(raws()).toEqual(['R 9.7 0250 FF5F 70\r', 'S10.5 00D0 FFC8 71', 'R10.9 0000 0000 00']);
    expect(shots.map(({ score, mode }) => ({ score, mode }))).toEqual([
      { score: 97, mode: 'MATCH' },
      { score: 105, mode: 'SIGHTING' },
      { score: 109, mode: 'MATCH' },
    ]);
    expect(sounds).toBe(3);
    expect(errors).toEqual([]);
    expect(port.written).toEqual([Buffer.from('R')]);
  });

  it('keeps a record’s bytes, including a byte-order mark, unchanged', async () => {
    await connect();

    receive(Buffer.from('﻿R 9.7 0250 FF5F 70\n', 'utf-8'), 0);

    expect(shots).toHaveLength(1);
    expect(shots[0]!.raw).toEqual(Buffer.from('﻿R 9.7 0250 FF5F 70', 'utf-8'));
  });

  it('stamps each frame with the arrival time of the chunk that completes it', async () => {
    await connect();

    receive('R 9.7 0250', 0);
    receive(' FF5F 70\nS10.5 00D0 FFC8 71\n', 300);
    receive('R10.9 0000 0000 00\n', 450);

    expect(shots.map((shot) => shot.timestamp.getTime() - start)).toEqual([300, 300, 450]);
  });

  it('keeps a partial line while chunks arrive less than one second apart', async () => {
    await connect();

    receive('R 9.7', 0);
    receive(' 0250', 600);
    receive(' FF5F 70\n', 1200);
    receive('S10.5 00D0', 2000);
    receive(' FFC8 71\n', 2999);

    expect(raws()).toEqual(['R 9.7 0250 FF5F 70', 'S10.5 00D0 FFC8 71']);
    expect(errors).toEqual([]);
  });

  it('drops a partial line after one second without data', async () => {
    await connect();

    receive('R 9.7 0250', 0);
    receive(' FF5F 70\n', 1000);

    expect(shots).toEqual([]);
    expect(errors).toEqual([{ error: expect.objectContaining({ code: 'DATA_CONVERSION_ERROR' }), recoverable: true }]);

    receive('S10.5 00D0 FFC8 71\n', 1100);
    expect(raws()).toEqual(['S10.5 00D0 FFC8 71']);
  });

  it('discards more than one MiB of unread data and reports it without closing the port', async () => {
    await connect();

    receive(Buffer.alloc(1024 * 1024, 0x41), 0);
    expect(errors).toEqual([]);
    receive('A', 10);
    expect(errors).toEqual([{ error: expect.objectContaining({ code: 'USB_PARSE_ERROR' }), recoverable: true }]);

    receive('R 9.7 0250 FF5F 70\n', 20);
    receive(Buffer.concat([Buffer.from('S10.5 00D0 FFC8 71\n'), Buffer.alloc(1024 * 1024, 0x41)]), 30);

    expect(raws()).toEqual(['R 9.7 0250 FF5F 70']);
    expect(errors).toHaveLength(2);
    expect(errors[1]).toEqual({ error: expect.objectContaining({ code: 'USB_PARSE_ERROR' }), recoverable: true });
    expect(manager.getStatus().isConnected).toBe(true);
    expect(port.isOpen).toBe(true);
  });

  it('starts a reconnected port without the previous partial line', async () => {
    await connect();
    receive('R 9.7 0250', 0);

    await manager.reconnect();
    port = ports.at(-1)!;
    receive(' FF5F 70\n', 100);
    receive('S10.5 00D0 FFC8 71\n', 200);

    expect(ports).toHaveLength(2);
    expect(raws()).toEqual(['S10.5 00D0 FFC8 71']);
    expect(errors).toEqual([{ error: expect.objectContaining({ code: 'DATA_CONVERSION_ERROR' }), recoverable: true }]);
  });

  it('frames chunks read in the diagnostic readable mode the same way', async () => {
    vi.stubEnv('USE_READABLE_MODE', 'true');
    try {
      await connect();
      vi.setSystemTime(start);
      port.readable.push(Buffer.from('R 9.7 02'), Buffer.from('50 FF5F 70\nS10.5'));
      port.emit('readable');
      await flushPromises();

      expect(raws()).toEqual(['R 9.7 0250 FF5F 70']);
      expect(shots[0]!.timestamp.getTime()).toBe(start);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
