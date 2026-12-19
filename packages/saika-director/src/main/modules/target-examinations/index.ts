export { targetExaminationsModule } from './targetExaminations.module';
export { TargetExaminationService } from './application/TargetExaminationService';
export { EvidenceHoldCompetitionDataGuard } from './application/EvidenceHoldCompetitionDataGuard';
export type {
  ITargetEvidenceReferences,
  ITargetExaminationRepository,
  TargetExaminationScope,
} from './domain/ITargetExaminationRepository';
export type { ITargetExaminationWorkflowPolicy } from './domain/ITargetExaminationWorkflowPolicy';
export { getTargetExaminationState } from './domain/TargetExaminationEntry';
