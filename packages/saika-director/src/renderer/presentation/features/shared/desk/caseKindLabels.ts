// SPDX-License-Identifier: Apache-2.0
import type { DeskReceiptPayload } from '@/shared/ipc/contracts/receiptDesk.contract';

export const caseKindLabels: Record<DeskReceiptPayload['caseKind'], string> = {
  SCORE_PROTEST: 'Score protest',
  EST_COMPLAINT: 'Electronic target display complaint',
  FINAL_EST_COMPLAINT: 'Finals electronic target display complaint',
  GENERAL_PROTEST: 'General protest',
  APPEAL: 'Appeal',
  RECONSIDERATION: 'Reconsideration',
  UNPROVIDED_MATTER: 'Matter not covered by the rules',
  SCHEDULE_VARIATION: 'Schedule variation',
  ELIGIBILITY: 'Eligibility',
  EQUIPMENT_FINDING: 'Equipment inspection finding',
  EMERGENCY: 'Emergency',
  CLASSIFICATION_REFERRAL: 'Classification referral',
  SAFEGUARDING_REFERRAL: 'Safeguarding referral',
  AUTHORITY_CONFLICT: 'Authority conflict',
  OTHER: 'Other or not yet classified',
};
