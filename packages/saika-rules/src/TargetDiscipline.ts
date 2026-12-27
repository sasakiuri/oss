// SPDX-License-Identifier: Apache-2.0

/** The disciplines a target face belongs to; saved settings and Director messages carry these names. */
export const TARGET_DISCIPLINES = [
  'AIR_RIFLE_10M',
  'AIR_PISTOL_10M',
  'RIFLE_50M',
  'RIFLE_300M',
  'PISTOL_50M',
  'PISTOL_25M',
  'BEAM_RIFLE_10M',
  'BEAM_PISTOL_10M',
] as const;

export type TargetDiscipline = (typeof TARGET_DISCIPLINES)[number];

export function isTargetDiscipline(value: string): value is TargetDiscipline {
  return (TARGET_DISCIPLINES as readonly string[]).includes(value);
}
