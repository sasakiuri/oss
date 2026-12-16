import type {
  AddTargetExaminationEvidencePayload,
  AppendTargetExaminationEntryPayload,
  CreateTargetExaminationCasePayload,
  LinkCaseScopePayload,
  TargetExaminationCaseDto,
  TargetExaminationEntryDto,
  TargetExaminationEvidenceDto,
  CaseScopeDto,
  CaseScopePayload,
} from '@/shared/ipc/contracts';

import type { ITargetExaminationRepository } from '../domain/ITargetExaminationRepository';
import type { ITargetExaminationWorkflowPolicy } from '../domain/ITargetExaminationWorkflowPolicy';
import { IssfTargetExaminationWorkflowPolicy } from '../domain/IssfTargetExaminationWorkflowPolicy';
import { TargetExaminationCase } from '../domain/TargetExaminationCase';
import {
  getTargetExaminationState,
  TargetExaminationEntry,
  type TargetExaminationState,
} from '../domain/TargetExaminationEntry';
import { TargetExaminationEvidence } from '../domain/TargetExaminationEvidence';
import { assertUniqueCaseScopes, CaseScopeLink } from '@/main/domain/caseScope';
import {
  HOLD_RELEASE_RULE_REFERENCE,
  targetExaminationChangeRefusal,
  targetExaminationEntryRefusal,
} from '@/shared/targetExaminationLifecycle';

/** Coordinates the independent, append-only EST examination and evidence-hold ledger. */
export class TargetExaminationService {
  constructor(
    private readonly repository: ITargetExaminationRepository,
    private readonly workflowPolicy: ITargetExaminationWorkflowPolicy = new IssfTargetExaminationWorkflowPolicy(),
  ) {}

  listAll(): TargetExaminationCaseDto[] {
    return this.projectCases(this.repository.findAllCases());
  }

  listByScope(scope: CaseScopePayload): TargetExaminationCaseDto[] {
    return this.projectCases(this.repository.findCasesByScope(scope));
  }

  getById(caseId: string): TargetExaminationCaseDto {
    const examination = this.requireCase(caseId);
    return this.projectCases([examination])[0]!;
  }

  create(input: CreateTargetExaminationCasePayload): TargetExaminationCaseDto {
    assertUniqueCaseScopes(input.scopes, 'Target examination scopes must be unique');
    const examination = TargetExaminationCase.create({
      ...input,
      occurredAt: new Date(input.occurredAt),
    });
    const scopes = input.scopes.map((scope) =>
      CaseScopeLink.create({
        caseId: examination.id,
        ...scope,
        linkedBy: input.openedBy,
        note: 'Linked when the target examination was opened',
      }),
    );
    this.repository.appendCase(examination, scopes);
    return toDto(examination, scopes, [], [], this.workflowPolicy);
  }

  linkScope(input: LinkCaseScopePayload): TargetExaminationCaseDto {
    refuse(targetExaminationChangeRefusal(this.requireState(input.caseId).status, true));
    const existing = this.repository.findScopesByCaseIds([input.caseId]).get(input.caseId) ?? [];
    if (existing.some((scope) => scope.scopeType === input.scope.scopeType && scope.scopeId === input.scope.scopeId)) {
      throw new Error('This scope is already linked to the target examination');
    }
    const scope = CaseScopeLink.create({
      caseId: input.caseId,
      ...input.scope,
      linkedBy: input.linkedBy,
      note: input.note,
    });
    this.repository.appendScope(scope);
    return this.getById(input.caseId);
  }

  addEvidence(input: AddTargetExaminationEvidencePayload): TargetExaminationCaseDto {
    refuse(targetExaminationChangeRefusal(this.requireState(input.caseId).status, false));
    const evidence = TargetExaminationEvidence.create({
      ...input,
      collectedAt: new Date(input.collectedAt),
    });
    this.repository.appendEvidence(evidence);
    return this.getById(input.caseId);
  }

  appendEntry(input: AppendTargetExaminationEntryPayload): TargetExaminationCaseDto {
    refuse(targetExaminationEntryRefusal(this.requireState(input.caseId), input.type));
    const entry = TargetExaminationEntry.create({
      ...input,
      ruleReference:
        input.type === 'HOLD_RELEASED' && input.ruleReference === undefined
          ? HOLD_RELEASE_RULE_REFERENCE
          : input.ruleReference,
    });
    this.repository.appendEntry(entry);
    return this.getById(input.caseId);
  }

  private requireCase(caseId: string): TargetExaminationCase {
    const examination = this.repository.findCaseById(caseId);
    if (!examination) throw new Error(`Target examination ${caseId} not found`);
    return examination;
  }

  /** The state that the examination's recorded entries leave it in; throws for an unknown examination. */
  private requireState(caseId: string): TargetExaminationState {
    this.requireCase(caseId);
    return getTargetExaminationState(this.repository.findEntriesByCaseIds([caseId]).get(caseId) ?? []);
  }

  private projectCases(examinations: readonly TargetExaminationCase[]): TargetExaminationCaseDto[] {
    const ids = examinations.map((examination) => examination.id);
    const scopes = this.repository.findScopesByCaseIds(ids);
    const evidence = this.repository.findEvidenceByCaseIds(ids);
    const entries = this.repository.findEntriesByCaseIds(ids);
    return examinations.map((examination) => {
      const examinationEvidence = evidence.get(examination.id) ?? [];
      const examinationEntries = entries.get(examination.id) ?? [];
      return toDto(
        examination,
        scopes.get(examination.id) ?? [],
        examinationEvidence,
        examinationEntries,
        this.workflowPolicy,
      );
    });
  }
}

function refuse(refusal: string | null): void {
  if (refusal) throw new Error(refusal);
}

function toDto(
  examination: TargetExaminationCase,
  scopes: readonly CaseScopeLink[],
  evidence: readonly TargetExaminationEvidence[],
  entries: readonly TargetExaminationEntry[],
  workflowPolicy: ITargetExaminationWorkflowPolicy,
): TargetExaminationCaseDto {
  const state = getTargetExaminationState(entries);
  const workflow = workflowPolicy.evaluate(examination, evidence, entries);
  return {
    id: examination.id,
    issueKind: examination.issueKind,
    occurredAt: examination.occurredAt.toISOString(),
    laneId: examination.laneId,
    firingPointNumber: examination.firingPointNumber,
    relayNumber: examination.relayNumber,
    athleteName: examination.athleteName,
    shotId: examination.shotId,
    summary: examination.summary,
    details: examination.details,
    ruleReferences: examination.ruleReferences,
    openedBy: examination.openedBy,
    createdAt: examination.createdAt.toISOString(),
    scopes: scopes.map(toScopeDto),
    evidence: evidence.map(toEvidenceDto),
    entries: entries.map(toEntryDto),
    workflow: { ...workflow, steps: [...workflow.steps] },
    ...state,
  };
}

function toScopeDto(scope: CaseScopeLink): CaseScopeDto {
  return {
    id: scope.id,
    caseId: scope.caseId,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    linkedBy: scope.linkedBy,
    note: scope.note,
    linkedAt: scope.linkedAt.toISOString(),
  };
}

function toEvidenceDto(evidence: TargetExaminationEvidence): TargetExaminationEvidenceDto {
  return {
    id: evidence.id,
    caseId: evidence.caseId,
    type: evidence.type,
    description: evidence.description,
    reference: evidence.reference,
    contentHashSha256: evidence.contentHashSha256,
    collectedBy: evidence.collectedBy,
    collectedAt: evidence.collectedAt.toISOString(),
    recordedAt: evidence.recordedAt.toISOString(),
  };
}

function toEntryDto(entry: TargetExaminationEntry): TargetExaminationEntryDto {
  return {
    id: entry.id,
    caseId: entry.caseId,
    type: entry.type,
    statement: entry.statement,
    ruleReference: entry.ruleReference,
    officialName: entry.officialName,
    recordedAt: entry.recordedAt.toISOString(),
  };
}
