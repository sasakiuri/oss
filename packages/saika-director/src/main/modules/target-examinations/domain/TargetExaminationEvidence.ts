import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, validDate, optionalText } from '@/main/domain/guards';
import { TARGET_EXAMINATION_EVIDENCE_TYPES } from '@/shared/ipc/contracts/targetExaminations.contract';

export type TargetExaminationEvidenceType = (typeof TARGET_EXAMINATION_EVIDENCE_TYPES)[number];

export interface CreateTargetExaminationEvidenceProps {
  caseId: string;
  type: TargetExaminationEvidenceType;
  description: string;
  reference?: string;
  contentHashSha256?: string;
  collectedBy: string;
  collectedAt: Date;
  recordedAt?: Date;
}

interface TargetExaminationEvidenceFields {
  id: string;
  caseId: string;
  type: TargetExaminationEvidenceType;
  description: string;
  reference: string | null;
  contentHashSha256: string | null;
  collectedBy: string;
  collectedAt: Date;
  recordedAt: Date;
}

/** Immutable chain-of-custody record for one examination item. */
export class TargetExaminationEvidence extends frozenRecord<TargetExaminationEvidenceFields>() {
  private constructor(fields: TargetExaminationEvidenceFields) {
    super(fields);
  }

  static create(props: CreateTargetExaminationEvidenceProps): TargetExaminationEvidence {
    validateType(props.type);
    const collectedAt = validDate(props.collectedAt, 'collectedAt');
    const recordedAt = validDate(props.recordedAt ?? new Date(), 'recordedAt');
    const hash = optionalText(props.contentHashSha256)?.toLowerCase() ?? null;
    if (hash !== null && !/^[a-f0-9]{64}$/.test(hash)) {
      throw new Error('contentHashSha256 must contain 64 hexadecimal characters');
    }
    return new TargetExaminationEvidence({
      id: crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      type: props.type,
      description: requiredText(props.description, 'description'),
      reference: optionalText(props.reference),
      contentHashSha256: hash,
      collectedBy: requiredText(props.collectedBy, 'collectedBy'),
      collectedAt,
      recordedAt,
    });
  }

  static reconstruct(props: TargetExaminationEvidenceFields): TargetExaminationEvidence {
    validateType(props.type);
    return new TargetExaminationEvidence({
      id: props.id,
      caseId: props.caseId,
      type: props.type,
      description: props.description,
      reference: props.reference,
      contentHashSha256: props.contentHashSha256,
      collectedBy: props.collectedBy,
      collectedAt: new Date(props.collectedAt.getTime()),
      recordedAt: new Date(props.recordedAt.getTime()),
    });
  }
}

function validateType(value: TargetExaminationEvidenceType): void {
  if (!TARGET_EXAMINATION_EVIDENCE_TYPES.includes(value)) throw new Error('evidence type is invalid');
}
