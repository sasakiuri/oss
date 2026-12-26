// SPDX-License-Identifier: Apache-2.0
import type { QualificationRecoverySettlementRecord } from './QualificationRecoverySettlement';

export interface IQualificationRecoverySettlementRepository {
  append(settlement: QualificationRecoverySettlementRecord): QualificationRecoverySettlementRecord;
  findByDecisionId(decisionId: string): QualificationRecoverySettlementRecord | null;
}
