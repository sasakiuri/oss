// SPDX-License-Identifier: Apache-2.0
import type { ShotDto } from '@/shared/ipc/contracts';
import { ShotDtoSchema } from '@/shared/ipc/contracts/session.contract';

/** The same tenths and recording flag as the session IPC. */
export function rendererShot(input: Partial<ShotDto> = {}): ShotDto {
  const { shotNumber = 1, mode = 'MATCH' } = input;
  return ShotDtoSchema.parse({
    id: `shot-${shotNumber}`,
    shotNumber,
    x: 0,
    y: 0,
    score: 105,
    innerTen: false,
    timestamp: '2026-01-14T10:00:00Z',
    mode,
    isRecorded: mode === 'MATCH',
    ...input,
  });
}
