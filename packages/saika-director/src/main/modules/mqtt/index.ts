// Module definition
export { mqttModule } from './mqtt.module';
export { mqttRuntimeOptionsFromEnvironment, type MqttRuntimeOptions } from './application/mqttRuntimeOptions';

// Public evidence port and composition-root adapter
export type { CompetitionShotObservation, ICompetitionShotJournal } from './domain/ICompetitionShotJournal';
export { originalReceiptFingerprint } from './domain/shotReceiptOriginal';
export type { IShotObservationEvidenceJournal, PendingObservation } from './domain/IShotObservationEvidenceJournal';
export { SafetyStopClearancePolicy } from './domain/SafetyStopClearancePolicy';
export type { IFiringWindowJournal } from './domain/IFiringWindowJournal';

export type {
  LaneConnected,
  MqttConnectionError,
  MqttControlStateChanged,
  FiringWindowViolationDetected,
} from './domain/events';
