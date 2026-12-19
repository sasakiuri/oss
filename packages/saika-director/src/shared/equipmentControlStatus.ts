import type { PostCompetitionEquipmentCheckDto } from './ipc/contracts';
export function isConfirmedFailure(status: PostCompetitionEquipmentCheckDto['status']): boolean {
  return status === 'FAILED_CONFIRMED' || status === 'DID_NOT_REPORT_CONFIRMED';
}
