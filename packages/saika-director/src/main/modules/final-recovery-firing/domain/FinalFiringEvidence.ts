import { canonicalJson } from '@sasakiuri/saika-rules';

import type { MalfunctionFiringEvidencePayload } from '@sasakiuri/saika-protocol/MalfunctionFiring';

/**
 * Whether Lane evidence adds to a run's latest evidence. Identical evidence adds nothing. Evidence may not reopen or
 * change a terminal firing status, nor remove or rewrite a captured recovery shot.
 */
export function addsFiringEvidence(
  previous: MalfunctionFiringEvidencePayload | null,
  incoming: MalfunctionFiringEvidencePayload,
): boolean {
  if (canonicalJson(previous) === canonicalJson(incoming)) return false;
  if (previous && previous.status !== 'RUNNING' && incoming.status !== previous.status)
    throw new Error('Lane evidence cannot reopen or change a terminal firing status');
  if (previous?.shots.some((shot, index) => canonicalJson(shot) !== canonicalJson(incoming.shots[index])))
    throw new Error('Lane evidence cannot remove or rewrite captured recovery shots');
  return true;
}
