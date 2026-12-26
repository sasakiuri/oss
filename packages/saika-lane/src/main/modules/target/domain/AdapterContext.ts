// SPDX-License-Identifier: Apache-2.0
import type { Discipline } from '@/main/modules/session/domain/Discipline';
import type { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import type { Mode } from '@/main/modules/session/domain/Mode';
import type { Score } from '@/main/modules/session/domain/Score';

/** The session state an adapter converts a record with, so the adapter itself stays stateless. */
export interface AdapterContext {
  readonly discipline: Discipline;
  /** The session mode, which a record takes when its device reports no mode. */
  readonly mode: Mode;
}

/**
 * One shot record as an adapter decodes it. Lane scores, numbers and places the shot when it records it; the
 * record's arrival time and bytes stay with the pipeline.
 */
export interface DecodedShot {
  /** Null for a miss. */
  readonly impactPoint: ImpactPoint | null;
  /** The score the device reports. */
  readonly score: Score;
  /** The mode the device reports, or the session mode for a device that reports none. */
  readonly mode: Mode;
}
