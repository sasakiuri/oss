import type { ShotObservationEvidencePayload } from '@sasakiuri/saika-protocol/Shots';
import type { ShotObservationEvidenceDto } from '@/shared/ipc/contracts';

/** A journaled or just observed Lane observation outcome as the renderer receives it. */
export function toShotObservationEvidenceDto(observed: {
  readonly evidence: ShotObservationEvidencePayload;
  readonly observedAt: Date;
}): ShotObservationEvidenceDto {
  return { ...observed.evidence, observedAt: observed.observedAt.toISOString() };
}
