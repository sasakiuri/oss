// SPDX-License-Identifier: Apache-2.0
import type { QualificationRecoveryShotPayload } from '@sasakiuri/saika-protocol/QualificationRecovery';

export interface IQualificationRecoveryShotOutbox {
  enqueue(payload: QualificationRecoveryShotPayload): void;
  hasShot(shotId: string): boolean;
  findPending(limit?: number): QualificationRecoveryShotPayload[];
  markPublished(shotId: string, publishedAt: Date): void;
}
