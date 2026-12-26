// SPDX-License-Identifier: Apache-2.0
import type {
  CreateEstBackupVerificationPayload,
  EstBackupColumnMappingDto,
  ResultScope,
} from '@/shared/ipc/contracts';

type ResultKind = CreateEstBackupVerificationPayload['resultKind'];

/** The backup source the official compares with the official results, as the form holds it. */
export interface BackupVerificationDraft {
  readonly kind: ResultKind;
  readonly keyType: CreateEstBackupVerificationPayload['keyType'];
  readonly detailRequirement: NonNullable<CreateEstBackupVerificationPayload['detailRequirement']>;
  readonly sourceName: string;
  readonly sourceReference: string;
  /** The backup records as JSON text. */
  readonly recordsText: string;
  /** True while the records are those of an imported or retained source; its reference cannot be edited. */
  readonly importedProvenance: boolean;
  /** The retained source of the records, sent with the comparison. */
  readonly sourceId?: string;
  readonly review: string;
  readonly official: string;
}

/** The comparison key that fits a result kind. */
function keyTypeFor(kind: ResultKind): CreateEstBackupVerificationPayload['keyType'] {
  return kind === 'INDIVIDUAL' ? 'START_NUMBER' : 'TEAM_ID';
}

export function initialDraft(kind: ResultKind): BackupVerificationDraft {
  return {
    kind,
    keyType: keyTypeFor(kind),
    detailRequirement: 'AVAILABLE',
    sourceName: '',
    sourceReference: '',
    recordsText: '[\n  { "key": "101", "rank": 1, "totalScore": 630.1 }\n]',
    importedProvenance: false,
    review: '',
    official: '',
  };
}

/** Another result kind, with the comparison key that fits it. */
export function withResultKind(kind: ResultKind): Pick<BackupVerificationDraft, 'kind' | 'keyType'> {
  return { kind, keyType: keyTypeFor(kind) };
}

/** Edited records. Records that no longer are a source's own drop its ID and reference. */
export function withRecordsText(draft: BackupVerificationDraft, recordsText: string): BackupVerificationDraft {
  return draft.importedProvenance
    ? { ...draft, recordsText, importedProvenance: false, sourceId: undefined, sourceReference: '' }
    : { ...draft, recordsText };
}

/** The records of an imported or retained source, with its name, reference and ID. */
export function withSource(
  draft: BackupVerificationDraft,
  source: {
    records: CreateEstBackupVerificationPayload['records'];
    sourceName: string;
    sourceReference: string;
  },
  sourceId: string | undefined,
): BackupVerificationDraft {
  return {
    ...draft,
    recordsText: JSON.stringify(source.records, null, 2),
    sourceName: source.sourceName,
    sourceReference: source.sourceReference,
    importedProvenance: true,
    sourceId,
  };
}

/** The comparison to retain. Throws when the records text is not JSON. */
export function verificationInput(
  draft: BackupVerificationDraft,
  eventId: string,
  resultScope: ResultScope,
): CreateEstBackupVerificationPayload {
  const records = JSON.parse(draft.recordsText) as CreateEstBackupVerificationPayload['records'];
  return {
    eventId,
    resultScope,
    resultKind: draft.kind,
    keyType: draft.keyType,
    sourceName: draft.sourceName,
    records,
    detailRequirement: draft.detailRequirement,
    ...(draft.sourceId ? { sourceId: draft.sourceId } : {}),
    ...(draft.sourceReference.trim() ? { sourceReference: draft.sourceReference } : {}),
    ...(draft.review.trim() ? { interventionReviewStatement: draft.review } : {}),
    officialName: draft.official,
  };
}

export type FileLayout = 'CANONICAL' | 'MAPPED';

export const initialMapping: EstBackupColumnMappingDto = {
  delimiter: ';',
  decimalSeparator: '.',
  keyColumn: 'Bib',
  totalScoreColumn: 'Total',
  rankColumn: null,
};

/** The column mapping to import with: the named shot and series columns without blank lines. */
export function selectedMapping(mapping: EstBackupColumnMappingDto): EstBackupColumnMappingDto {
  return {
    ...mapping,
    shotScoreColumns: mapping.shotScoreColumns?.map((name) => name.trim()).filter(Boolean),
    seriesScoreColumns: mapping.seriesScoreColumns?.map((name) => name.trim()).filter(Boolean),
  };
}
