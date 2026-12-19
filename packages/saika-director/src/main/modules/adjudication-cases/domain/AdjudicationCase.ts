import { frozenRecord } from '@/main/domain/frozenRecord';
import type { CaseEntryType } from '@/shared/caseLifecycle';
import { CASE_ENTRY_TYPES } from '@/shared/ipc/contracts/caseEntry.schema';
import { requiredText, optionalText, validDate } from '@/main/domain/guards';
import { CASE_SCOPE_TYPES } from '@/shared/ipc/contracts/caseScope.schema';
import {
  ADJUDICATION_CASE_CATEGORIES,
  ADJUDICATION_ARTIFACT_TYPES,
  ADJUDICATION_LINK_RELATIONS,
} from '@/shared/ipc/contracts/adjudicationCases.contract';
import { withoutReversed } from '@/main/domain/withoutReversed';

export type AdjudicationCaseScopeType = (typeof CASE_SCOPE_TYPES)[number];
export type AdjudicationCaseCategory = (typeof ADJUDICATION_CASE_CATEGORIES)[number];
export type AdjudicationArtifactType = (typeof ADJUDICATION_ARTIFACT_TYPES)[number];
export type AdjudicationLinkRelation = (typeof ADJUDICATION_LINK_RELATIONS)[number];

interface AdjudicationCaseFields {
  id: string;
  scopeType: AdjudicationCaseScopeType;
  scopeId: string;
  category: AdjudicationCaseCategory;
  subject: string;
  summary: string;
  openedBy: string;
  openedAt: Date;
  createdAt: Date;
}

export class AdjudicationCase extends frozenRecord<AdjudicationCaseFields>() {
  private constructor(fields: AdjudicationCaseFields) {
    super(fields);
  }

  static create(props: {
    id?: string;
    scopeType: AdjudicationCaseScopeType;
    scopeId: string;
    category: AdjudicationCaseCategory;
    subject: string;
    summary: string;
    openedBy: string;
    openedAt?: Date;
    createdAt?: Date;
  }): AdjudicationCase {
    if (!CASE_SCOPE_TYPES.includes(props.scopeType)) throw new Error('Adjudication scope is invalid');
    if (!ADJUDICATION_CASE_CATEGORIES.includes(props.category)) throw new Error('Adjudication category is invalid');
    return new AdjudicationCase({
      id: props.id ?? crypto.randomUUID(),
      scopeType: props.scopeType,
      scopeId: requiredText(props.scopeId, 'scopeId'),
      category: props.category,
      subject: requiredText(props.subject, 'subject'),
      summary: requiredText(props.summary, 'summary'),
      openedBy: requiredText(props.openedBy, 'openedBy'),
      openedAt: validDate(props.openedAt ?? new Date(), 'openedAt'),
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
    });
  }

  static reconstruct(
    props: Parameters<typeof AdjudicationCase.create>[0] & { id: string; createdAt: Date },
  ): AdjudicationCase {
    return AdjudicationCase.create(props);
  }
}

interface AdjudicationCaseEntryFields {
  id: string;
  caseId: string;
  type: CaseEntryType;
  statement: string;
  officialName: string;
  ruleReference: string | null;
  occurredAt: Date;
  recordedAt: Date;
}

export class AdjudicationCaseEntry extends frozenRecord<AdjudicationCaseEntryFields>() {
  private constructor(fields: AdjudicationCaseEntryFields) {
    super(fields);
  }

  static create(props: {
    id?: string;
    caseId: string;
    type: CaseEntryType;
    statement: string;
    officialName: string;
    ruleReference?: string | null;
    occurredAt?: Date;
    recordedAt?: Date;
  }): AdjudicationCaseEntry {
    if (!CASE_ENTRY_TYPES.includes(props.type)) throw new Error('Adjudication entry type is invalid');
    return new AdjudicationCaseEntry({
      id: props.id ?? crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      type: props.type,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      ruleReference: optionalText(props.ruleReference),
      occurredAt: validDate(props.occurredAt ?? new Date(), 'occurredAt'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
    });
  }

  static reconstruct(
    props: Parameters<typeof AdjudicationCaseEntry.create>[0] & { id: string; recordedAt: Date },
  ): AdjudicationCaseEntry {
    return AdjudicationCaseEntry.create(props);
  }
}

export type AdjudicationCaseLinkOperation = 'ADD' | 'REMOVE';

interface AdjudicationCaseLinkFields {
  readonly id: string;
  readonly caseId: string;
  readonly operation: AdjudicationCaseLinkOperation;
  readonly artifactType: AdjudicationArtifactType;
  readonly artifactId: string;
  readonly relation: AdjudicationLinkRelation;
  readonly labelSnapshot: string;
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: Date;
  readonly reversesLinkId: string | null;
}

export class AdjudicationCaseLink extends frozenRecord<AdjudicationCaseLinkFields>() {
  private constructor(fields: AdjudicationCaseLinkFields) {
    super(fields);
  }

  static add(props: {
    id?: string;
    caseId: string;
    artifactType: AdjudicationArtifactType;
    artifactId: string;
    relation: AdjudicationLinkRelation;
    labelSnapshot: string;
    statement: string;
    officialName: string;
    recordedAt?: Date;
  }): AdjudicationCaseLink {
    return this.create('ADD', { ...props, reversesLinkId: null });
  }

  static remove(props: {
    id?: string;
    caseId: string;
    source: AdjudicationCaseLink;
    statement: string;
    officialName: string;
    recordedAt?: Date;
  }): AdjudicationCaseLink {
    if (props.source.operation !== 'ADD') throw new Error('Only an added artifact link can be removed');
    return this.create('REMOVE', {
      ...props,
      artifactType: props.source.artifactType,
      artifactId: props.source.artifactId,
      relation: props.source.relation,
      labelSnapshot: props.source.labelSnapshot,
      reversesLinkId: props.source.id,
    });
  }

  static reconstruct(props: AdjudicationCaseLinkFields): AdjudicationCaseLink {
    return this.create(props.operation, props);
  }

  private static create(
    operation: AdjudicationCaseLinkOperation,
    props: {
      id?: string;
      caseId: string;
      artifactType: AdjudicationArtifactType;
      artifactId: string;
      relation: AdjudicationLinkRelation;
      labelSnapshot: string;
      statement: string;
      officialName: string;
      recordedAt?: Date;
      reversesLinkId: string | null;
    },
  ): AdjudicationCaseLink {
    if (!ADJUDICATION_ARTIFACT_TYPES.includes(props.artifactType)) throw new Error('Artifact type is invalid');
    if (!ADJUDICATION_LINK_RELATIONS.includes(props.relation)) throw new Error('Artifact relation is invalid');
    if ((operation === 'REMOVE') !== Boolean(props.reversesLinkId)) {
      throw new Error('A removed artifact link must identify the link it reverses');
    }
    return new AdjudicationCaseLink({
      id: props.id ?? crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      operation,
      artifactType: props.artifactType,
      artifactId: requiredText(props.artifactId, 'artifactId'),
      relation: props.relation,
      labelSnapshot: requiredText(props.labelSnapshot, 'labelSnapshot'),
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
      reversesLinkId: props.reversesLinkId,
    });
  }
}

export function activeAdjudicationLinks(history: readonly AdjudicationCaseLink[]): AdjudicationCaseLink[] {
  return withoutReversed(history, {
    reverses: (link) => (link.operation === 'REMOVE' ? link.reversesLinkId : null),
    isActive: (link) => link.operation === 'ADD',
  });
}
