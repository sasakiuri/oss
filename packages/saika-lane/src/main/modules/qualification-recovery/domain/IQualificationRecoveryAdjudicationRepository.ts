// SPDX-License-Identifier: Apache-2.0
import type { QualificationRecoveryAdjudicationRecord } from './QualificationRecoveryAdjudication';

export interface IQualificationRecoveryAdjudicationRepository {
  append(adjudication: QualificationRecoveryAdjudicationRecord): QualificationRecoveryAdjudicationRecord;
  findByRunId(runId: string): QualificationRecoveryAdjudicationRecord | null;
}
