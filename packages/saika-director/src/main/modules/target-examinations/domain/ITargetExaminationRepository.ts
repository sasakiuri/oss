import type { TargetExaminationCase } from './TargetExaminationCase';
import type { TargetExaminationEntry } from './TargetExaminationEntry';
import type { TargetExaminationEvidence } from './TargetExaminationEvidence';
import type { CaseScopeLink, CaseScopeType } from '@/main/domain/caseScope';

export interface TargetExaminationScope {
  scopeType: CaseScopeType;
  scopeId: string;
}

export interface ITargetExaminationRepository {
  appendCase(examination: TargetExaminationCase, scopes: readonly CaseScopeLink[]): void;
  findCaseById(id: string): TargetExaminationCase | null;
  findAllCases(): TargetExaminationCase[];
  findCasesByScope(scope: TargetExaminationScope): TargetExaminationCase[];
  appendScope(scope: CaseScopeLink): void;
  findScopesByCaseIds(caseIds: readonly string[]): Map<string, CaseScopeLink[]>;
  appendEvidence(evidence: TargetExaminationEvidence): void;
  findEvidenceByCaseIds(caseIds: readonly string[]): Map<string, TargetExaminationEvidence[]>;
  appendEntry(entry: TargetExaminationEntry): void;
  findEntriesByCaseIds(caseIds: readonly string[]): Map<string, TargetExaminationEntry[]>;
}

/** The immutable custody links of an event or case, independent of the current examination state. */
export interface TargetEvidenceReference {
  readonly evidenceId: string;
  readonly caseId: string;
  readonly sha256: string | null;
}

export interface ITargetEvidenceReferences {
  forEvent(eventId: string): TargetEvidenceReference[];
  forCase(caseId: string): TargetEvidenceReference[];
}
