// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import type { USBConnectionConfig } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { ShotData } from '@/main/modules/connection/domain/ShotData';
import { USBDataPipeline } from '@/main/modules/connection/infra/usb/USBDataPipeline';
import { USBEventEmitter } from '@/main/modules/connection/infra/usb/USBEventEmitter';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import { DataConversionService } from '@/main/modules/target/infra/DataConversionService';
import { targetModule } from '@/main/modules/target/target.module';

import { validRedDotFrame, validRedDotPistolFrame } from '../../../../../helpers/redDotFixtures';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const receivedAt = new Date('2026-12-17T03:00:00.000Z');

/** Runs whole frames through the real adapters and returns what the pipeline emits. */
function convert(
  frames: readonly Buffer[],
  config: Pick<USBConnectionConfig, 'manufacturer' | 'deviceId'>,
  context: { discipline: Discipline; mode: Mode },
) {
  const registry = new AdapterRegistry();
  targetModule.register({ adapterRegistry: registry });
  const emitter = new USBEventEmitter();
  const pipeline = new USBDataPipeline(new DataConversionService(registry), emitter);
  pipeline.setSessionContextProvider(() => context);
  const emitted: Array<ShotData | string> = [];
  emitter.on('data', (data) => emitted.push(data));
  emitter.on('error', ({ error }) => emitted.push(`error: ${(error as { code?: string }).code ?? error.message}`));
  for (const frame of frames)
    pipeline.processShotFrame(frame, receivedAt, { portName: 'COM3', baudRate: 9600, ...config });
  return emitted;
}

describe('target frame conversion through the pipeline', () => {
  it('emits the MT201 coordinates, score and device mode of each record', () => {
    const frames = ['R 9.7 0250 FF5F 70', 'S10.5 00D0 FFC8 71', 'R 0.0 7FFF 7FFF 00', 'X garbage'].map((text) =>
      Buffer.from(text),
    );

    expect(
      convert(
        frames,
        { manufacturer: TargetManufacturer.kohto(), deviceId: 'MT201' },
        {
          discipline: Discipline.beamRifle10m(),
          mode: Mode.sighting(),
        },
      ),
    ).toEqual([
      { x: 592 / 150, y: -161 / 150, timestamp: receivedAt, score: 97, mode: 'MATCH', raw: frames[0] },
      { x: 208 / 150, y: -56 / 150, timestamp: receivedAt, score: 105, mode: 'SIGHTING', raw: frames[1] },
      { x: null, y: null, timestamp: receivedAt, score: 0, mode: 'MATCH', raw: frames[2] },
      'error: DATA_CONVERSION_ERROR',
    ]);
  });

  it('emits the BPT-216 coordinates and score with the session mode', () => {
    const frames = [Buffer.from('10.90,123,-456,0,0,T'), Buffer.from('P 6.9 FAC3 F474 4F')];

    expect(
      convert(
        frames,
        { manufacturer: TargetManufacturer.kohto(), deviceId: 'BPT216' },
        {
          discipline: Discipline.beamPistol10m(),
          mode: Mode.match(),
        },
      ),
    ).toEqual([
      { x: 1.23, y: -4.56, timestamp: receivedAt, score: 109, mode: 'MATCH', raw: frames[0] },
      { x: -13.41, y: -29.56, timestamp: receivedAt, score: 69, mode: 'MATCH', raw: frames[1] },
    ]);
    expect(
      convert(
        frames.slice(0, 1),
        { manufacturer: TargetManufacturer.kohto(), deviceId: 'BPT216' },
        {
          discipline: Discipline.beamRifle10m(),
          mode: Mode.match(),
        },
      ),
    ).toEqual(['error: DATA_CONVERSION_ERROR']);
  });

  it('emits the RedDot coordinates and score with the session mode for both profiles', () => {
    const rifle = validRedDotFrame();
    const pistol = validRedDotPistolFrame();
    const disag = TargetManufacturer.disag();

    expect(
      convert(
        [rifle],
        { manufacturer: disag, deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE' },
        {
          discipline: Discipline.airRifle10m(),
          mode: Mode.sighting(),
        },
      ),
    ).toEqual([{ x: 3, y: 4, timestamp: receivedAt, score: 90, mode: 'SIGHTING', raw: rifle }]);
    expect(
      convert(
        [pistol],
        { manufacturer: disag, deviceId: 'DISAG_KT_RDT_ZIE_1_PISTOL' },
        {
          discipline: Discipline.airPistol10m(),
          mode: Mode.match(),
        },
      ),
    ).toEqual([expect.objectContaining({ timestamp: receivedAt, mode: 'MATCH', raw: pistol })]);
    expect(
      convert(
        [rifle],
        { manufacturer: disag, deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE' },
        {
          discipline: Discipline.rifle50m(),
          mode: Mode.match(),
        },
      ),
    ).toEqual(['error: DATA_CONVERSION_ERROR']);
  });

  it('converts a Kohto profile saved without a device ID as MT201 records', () => {
    const frame = Buffer.from('R 9.7 0250 FF5F 70');

    expect(
      convert(
        [frame],
        { manufacturer: TargetManufacturer.kohto() },
        {
          discipline: Discipline.airRifle10m(),
          mode: Mode.sighting(),
        },
      ),
    ).toEqual([{ x: 592 / 150, y: -161 / 150, timestamp: receivedAt, score: 97, mode: 'MATCH', raw: frame }]);
  });
});
