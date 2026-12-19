import { lifecycleEntryTypes } from '@/shared/procedureLifecycle';
import { RECORD_CLAIM_LIFECYCLE } from '@/shared/recordClaimLifecycle';
import { Button } from '../shared/common/Button';

import type { RecordClaim, RecordEntryType } from './resultsBookPresentation';

/** The entries a record claim accepts in its current status. */
export function RecordClaimActions({
  claim,
  busy,
  hasActor,
  hasDelegate,
  hasTechnicalReference,
  onAction,
}: {
  claim: RecordClaim;
  busy: boolean;
  hasActor: boolean;
  hasDelegate: boolean;
  hasTechnicalReference: boolean;
  onAction: (type: RecordEntryType) => void;
}) {
  const action = (type: RecordEntryType, label: string, enabled: boolean, danger = false) => (
    <Button
      key={type}
      size="sm"
      variant={danger ? 'danger' : 'secondary'}
      disabled={busy || !enabled}
      onClick={() => onAction(type)}
    >
      {label}
    </Button>
  );
  const actions = lifecycleEntryTypes(RECORD_CLAIM_LIFECYCLE, claim.status).map((type) => {
    switch (type) {
      case 'TD_CONFIRMED':
        return action(type, 'TD confirm', hasDelegate);
      case 'SUBMITTED':
        return action(type, 'Record submission', hasActor);
      case 'TECHNICAL_COMMITTEE_VERIFIED':
        return action(type, 'Verify', hasTechnicalReference);
      case 'REJECTED':
        return action(type, 'Reject', hasActor, true);
      case 'REOPENED':
        return action(type, 'Reopen', hasActor);
      case 'VOID':
        return action(type, 'Void', claim.status === 'VERIFIED' ? hasTechnicalReference : hasActor, true);
    }
  });
  return <div className="flex flex-wrap gap-2">{actions}</div>;
}
