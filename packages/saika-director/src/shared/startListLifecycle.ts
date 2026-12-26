// SPDX-License-Identifier: Apache-2.0
import type { StartListEntryDto, StartListVersionDto } from './ipc/contracts';

type ApprovalState = Pick<StartListVersionDto, 'status' | 'distributionMode' | 'contentApproval' | 'paperlessApproval'>;

/** Rules shared by the version controls and the service. The service checks the stored snapshot and the signer separately. */
export function startListRefusal(version: ApprovalState, action: StartListEntryDto['type']): string | null {
  const { status, distributionMode, contentApproval, paperlessApproval } = version;
  switch (action) {
    case 'CONTENT_APPROVED':
      return contentApproval ? 'This Start List version is already content-approved' : null;
    case 'PAPERLESS_APPROVED':
      if (distributionMode !== 'PAPERLESS') return 'This Start List version uses printed distribution';
      if (!contentApproval) return 'Content approval is required before paperless approval';
      return paperlessApproval ? 'Paperless distribution is already approved' : null;
    case 'DISTRIBUTED':
      if (!contentApproval) return 'Content approval is required before distribution';
      return distributionMode === 'PAPERLESS' && !paperlessApproval
        ? 'Technical Delegate paperless approval is required before distribution'
        : null;
    case 'VOID':
      return status === 'DRAFT' || status === 'APPROVED'
        ? null
        : 'A distributed Start List must be withdrawn, not voided';
    case 'WITHDRAWN':
      return status === 'DISTRIBUTED' ? null : 'Only a distributed Start List can be withdrawn';
  }
}
