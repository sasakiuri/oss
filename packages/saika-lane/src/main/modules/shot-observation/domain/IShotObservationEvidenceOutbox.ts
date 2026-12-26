// SPDX-License-Identifier: Apache-2.0

import type { ShotObservationEvidence } from './ShotObservationEvidence';

/** Read/acknowledgement side of the durable evidence outbox. */
export interface IShotObservationEvidenceOutbox {
  findPending(limit?: number): Promise<readonly ShotObservationEvidence[]>;
  markPublished(evidenceId: string, publishedAt: Date): Promise<void>;
}
