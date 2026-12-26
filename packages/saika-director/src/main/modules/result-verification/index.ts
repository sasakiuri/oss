export { resultVerificationModule } from './resultVerification.module';
export { ResultVerificationService } from './application/ResultVerificationService';
export {
  ResultVerificationSourceRegistry,
  rankedVerificationResults,
  type IResultVerificationSource,
  type IResultVerificationSourceResolver,
  type ResultVerificationSourceSnapshot,
  type VerifiableResult,
} from './application/ResultVerificationSource';
export {
  type ITeamResultVerificationReadiness,
  type TeamResultVerificationKind,
  type TeamResultVerificationReadiness,
  type TeamResultVerificationReadinessRequest,
} from './application/ITeamResultVerificationReadiness';
export type { IResultVerificationRepository } from './domain/IResultVerificationRepository';
