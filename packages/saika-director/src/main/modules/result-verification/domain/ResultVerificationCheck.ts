import { frozenRecord } from '@/main/domain/frozenRecord';
import { optionalText, requiredText, sha256Digest } from '@/main/domain/guards';
import {
  RESULT_EVIDENCE_SOURCES,
  RESULT_COMPARISON_STATUSES,
} from '@/shared/ipc/contracts/resultVerification.contract';

export type ResultEvidenceSource = (typeof RESULT_EVIDENCE_SOURCES)[number];
export type ResultComparisonStatus = (typeof RESULT_COMPARISON_STATUSES)[number];

export interface CreateResultVerificationCheckProps {
  eventId: string;
  resultId: string;
  participantId: string;
  playerName: string;
  resultRevision: string;
  resultRank: number;
  scoreX10: number;
  decisionCountAtCheck: number;
  evidenceSource: ResultEvidenceSource;
  evidenceReference: string;
  comparisonStatus: ResultComparisonStatus;
  manualInterventionsReviewed: boolean;
  note?: string;
  officialName: string;
  checkedAt?: Date;
}

interface ResultVerificationCheckFields {
  readonly id: string;
  readonly eventId: string;
  readonly resultId: string;
  readonly participantId: string;
  readonly playerName: string;
  readonly resultRevision: string;
  readonly resultRank: number;
  readonly scoreX10: number;
  readonly decisionCountAtCheck: number;
  readonly evidenceSource: ResultEvidenceSource;
  readonly evidenceReference: string;
  readonly comparisonStatus: ResultComparisonStatus;
  readonly manualInterventionsReviewed: boolean;
  readonly note: string | null;
  readonly officialName: string;
  readonly checkedAt: Date;
}

/** Immutable evidence that an RTS Jury member compared one result revision. */
export class ResultVerificationCheck extends frozenRecord<ResultVerificationCheckFields>() {
  private constructor(fields: ResultVerificationCheckFields) {
    super(fields);
  }

  static create(props: CreateResultVerificationCheckProps): ResultVerificationCheck {
    validate(props);
    return new ResultVerificationCheck({
      id: crypto.randomUUID(),
      eventId: props.eventId,
      resultId: props.resultId,
      participantId: props.participantId,
      playerName: props.playerName.trim(),
      resultRevision: props.resultRevision,
      resultRank: props.resultRank,
      scoreX10: props.scoreX10,
      decisionCountAtCheck: props.decisionCountAtCheck,
      evidenceSource: props.evidenceSource,
      evidenceReference: props.evidenceReference.trim(),
      comparisonStatus: props.comparisonStatus,
      manualInterventionsReviewed: props.manualInterventionsReviewed,
      note: optionalText(props.note),
      officialName: props.officialName.trim(),
      checkedAt: new Date((props.checkedAt ?? new Date()).getTime()),
    });
  }

  static reconstruct(props: CreateResultVerificationCheckProps & { id: string }): ResultVerificationCheck {
    return new ResultVerificationCheck({
      id: props.id,
      eventId: props.eventId,
      resultId: props.resultId,
      participantId: props.participantId,
      playerName: props.playerName,
      resultRevision: props.resultRevision,
      resultRank: props.resultRank,
      scoreX10: props.scoreX10,
      decisionCountAtCheck: props.decisionCountAtCheck,
      evidenceSource: props.evidenceSource,
      evidenceReference: props.evidenceReference,
      comparisonStatus: props.comparisonStatus,
      manualInterventionsReviewed: props.manualInterventionsReviewed,
      note: props.note ?? null,
      officialName: props.officialName,
      checkedAt: new Date((props.checkedAt ?? new Date()).getTime()),
    });
  }
}

function validate(props: CreateResultVerificationCheckProps): void {
  for (const [name, value] of [
    ['eventId', props.eventId],
    ['resultId', props.resultId],
    ['participantId', props.participantId],
    ['playerName', props.playerName],
    ['evidenceReference', props.evidenceReference],
    ['officialName', props.officialName],
  ] as const) {
    requiredText(value, name);
  }
  sha256Digest(props.resultRevision, 'resultRevision');
  if (!Number.isInteger(props.resultRank) || props.resultRank < 1) throw new Error('resultRank must be positive');
  if (!Number.isInteger(props.scoreX10) || props.scoreX10 < 0) throw new Error('scoreX10 must be non-negative');
  if (!Number.isInteger(props.decisionCountAtCheck) || props.decisionCountAtCheck < 0) {
    throw new Error('decisionCountAtCheck must be non-negative');
  }
  const checkedAt = props.checkedAt ?? new Date();
  if (!Number.isFinite(checkedAt.getTime())) throw new Error('checkedAt must be valid');
}
