import { frozenRecord } from '@/main/domain/frozenRecord';
import type { ResultScope } from '@/shared/ipc/contracts';
import { requiredText, sha256Digest } from '@/main/domain/guards';
import { withoutReversed } from '@/main/domain/withoutReversed';
import type { OfficialSigningEvidence } from '../../official-signing';

export type ResultApprovalEntryType = 'APPROVAL' | 'REVOCATION';

export interface ResultListApprovalTarget {
  eventId: string;
  resultScope: ResultScope;
  snapshotRevision: string;
  requiredIndividualChecks: number;
  requiredTeamChecks: number;
  checkIds: readonly string[];
}

interface ResultListApprovalEntryFields {
  readonly id: string;
  readonly eventId: string;
  readonly resultScope: ResultScope;
  readonly type: ResultApprovalEntryType;
  readonly snapshotRevision: string;
  readonly requiredIndividualChecks: number;
  readonly requiredTeamChecks: number;
  readonly checkIds: readonly string[];
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: Date;
  readonly reversesApprovalId: string | null;
  readonly signingEvidence: OfficialSigningEvidence | null;
}

/** Append-only RTS Jury sign-off or an explicit revocation of one sign-off. */
export class ResultListApprovalEntry extends frozenRecord<ResultListApprovalEntryFields>() {
  private constructor(fields: ResultListApprovalEntryFields) {
    super({
      ...fields,
      checkIds: Object.freeze([...fields.checkIds]),
      signingEvidence: fields.signingEvidence ? Object.freeze({ ...fields.signingEvidence }) : null,
    });
  }

  static createApproval(
    target: ResultListApprovalTarget & {
      statement: string;
      officialName: string;
      recordedAt?: Date;
      signingEvidence?: OfficialSigningEvidence;
    },
  ): ResultListApprovalEntry {
    validateTarget(target);
    requiredText(target.statement, 'statement');
    requiredText(target.officialName, 'officialName');
    return new ResultListApprovalEntry({
      id: crypto.randomUUID(),
      eventId: target.eventId,
      resultScope: target.resultScope,
      type: 'APPROVAL',
      snapshotRevision: target.snapshotRevision,
      requiredIndividualChecks: target.requiredIndividualChecks,
      requiredTeamChecks: target.requiredTeamChecks,
      checkIds: target.checkIds,
      statement: target.statement.trim(),
      officialName: target.officialName.trim(),
      recordedAt: validDate(target.recordedAt),
      reversesApprovalId: null,
      signingEvidence: target.signingEvidence ?? null,
    });
  }

  static createRevocation(
    approval: ResultListApprovalEntry,
    props: { reason: string; officialName: string; recordedAt?: Date; signingEvidence?: OfficialSigningEvidence },
  ): ResultListApprovalEntry {
    if (approval.type !== 'APPROVAL') throw new Error('Only an approval can be revoked');
    requiredText(props.reason, 'reason');
    requiredText(props.officialName, 'officialName');
    return new ResultListApprovalEntry({
      id: crypto.randomUUID(),
      eventId: approval.eventId,
      resultScope: approval.resultScope,
      type: 'REVOCATION',
      snapshotRevision: approval.snapshotRevision,
      requiredIndividualChecks: approval.requiredIndividualChecks,
      requiredTeamChecks: approval.requiredTeamChecks,
      checkIds: approval.checkIds,
      statement: props.reason.trim(),
      officialName: props.officialName.trim(),
      recordedAt: validDate(props.recordedAt),
      reversesApprovalId: approval.id,
      signingEvidence: props.signingEvidence ?? null,
    });
  }

  static reconstruct(
    props: Omit<ResultListApprovalEntryFields, 'signingEvidence'> & {
      signingEvidence?: OfficialSigningEvidence | null;
    },
  ): ResultListApprovalEntry {
    return new ResultListApprovalEntry({
      id: props.id,
      eventId: props.eventId,
      resultScope: props.resultScope,
      type: props.type,
      snapshotRevision: props.snapshotRevision,
      requiredIndividualChecks: props.requiredIndividualChecks,
      requiredTeamChecks: props.requiredTeamChecks,
      checkIds: props.checkIds,
      statement: props.statement,
      officialName: props.officialName,
      recordedAt: new Date(props.recordedAt.getTime()),
      reversesApprovalId: props.reversesApprovalId,
      signingEvidence: props.signingEvidence ?? null,
    });
  }
}

export function getActiveResultListApprovals(entries: readonly ResultListApprovalEntry[]): ResultListApprovalEntry[] {
  return withoutReversed(entries, {
    reverses: (entry) => (entry.type === 'REVOCATION' ? entry.reversesApprovalId : null),
    isActive: (entry) => entry.type === 'APPROVAL',
  });
}

function validateTarget(target: ResultListApprovalTarget): void {
  requiredText(target.eventId, 'eventId');
  sha256Digest(target.snapshotRevision, 'snapshotRevision');
  if (!Number.isInteger(target.requiredIndividualChecks) || target.requiredIndividualChecks < 0) {
    throw new Error('requiredIndividualChecks must be non-negative');
  }
  if (!Number.isInteger(target.requiredTeamChecks) || target.requiredTeamChecks < 0) {
    throw new Error('requiredTeamChecks must be non-negative');
  }
  if (
    new Set(target.checkIds).size !== target.checkIds.length ||
    target.checkIds.some((id) => id.trim().length === 0)
  ) {
    throw new Error('checkIds must be unique and non-empty');
  }
}

function validDate(value: Date | undefined): Date {
  const date = value ?? new Date();
  if (!Number.isFinite(date.getTime())) throw new Error('recordedAt must be valid');
  return new Date(date.getTime());
}
