import type { PostCompetitionEquipmentCheckDto } from './ipc/contracts/postCompetitionEquipmentControl.contract';

export { equipmentTestIssues } from './equipmentControlPolicy';

export function isConfirmedFailure(status: PostCompetitionEquipmentCheckDto['status']): boolean {
  return status === 'FAILED_CONFIRMED' || status === 'DID_NOT_REPORT_CONFIRMED';
}

type EquipmentStatus = PostCompetitionEquipmentCheckDto['status'];
type EntryKind = Pick<PostCompetitionEquipmentCheckDto['entries'][number], 'type'>;

/**
 * Forms use the projected status. A write also checks the journal for a prior notice
 * hidden by a later test and any confirmation, even one referencing a different test.
 */
export function equipmentControlRefusals(status: EquipmentStatus, entries?: readonly EntryKind[]) {
  const voided = status === 'VOIDED' ? 'The equipment check is voided' : null;
  const tested = status !== 'SELECTED' && status !== 'NOTIFIED';
  const test = voided ?? (tested ? 'A test result is already recorded' : null);
  const notified = status === 'NOTIFIED' || entries?.some((entry) => entry.type === 'NOTICE_ISSUED');
  const confirmed = isConfirmedFailure(status) || entries?.some((entry) => entry.type === 'FAILURE_CONFIRMED');
  return {
    notice: voided ?? (notified ? 'Written notice is already recorded' : test),
    test,
    nonReport: test ?? (notified ? null : 'Failure to report requires a recorded written notice'),
    confirm:
      voided ??
      (!tested || status === 'PASSED'
        ? 'Only a failed or non-report result can be confirmed'
        : confirmed
          ? 'Failure is already confirmed'
          : null),
    voidCheck:
      voided ??
      (confirmed ? 'A confirmed failure cannot be voided; record any appeal in the separate appeal workflow' : null),
  };
}
