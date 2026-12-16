// Value Objects (used cross-module)
export type { Event } from './domain/Event';
export { EventId } from './domain/EventId';
export { ParticipantId } from './domain/ParticipantId';
export { Participant } from './domain/Participant';
export { FiringPointAssignment } from './domain/FiringPointAssignment';
export type { ParticipantGender, ParticipantEntryStatus, ParticipantOfficialEntry } from './domain/Participant';
export type { IParticipantRepository } from './domain/IParticipantRepository';
export type { IEventRepository } from './domain/IEventRepository';
export type { EventSummary, IEventSummaryReader } from './domain/IEventSummaryReader';
export type {
  ChampionshipRecord,
  EventLabels,
  EventRecord,
  EventReferenceRecord,
  IChampionshipRecordReader,
  ParticipantEntryRecord,
  ParticipantRecord,
  ParticipantReferenceRecord,
} from './domain/IChampionshipRecordReader';
export { EventDefinitionReader, type IEventDefinitionReader } from './application/EventDefinitionReader';
export type { IFiringPointAssignmentRepository } from './domain/IFiringPointAssignmentRepository';

// Cross-module query token & types (used by board & results modules)
export { GetEventByIdToken, GetFiringPointAssignmentsByRelayToken } from './application/championshipQueries';
export type {
  GetEventByIdQuery,
  GetEventByIdResponse,
  GetFiringPointAssignmentsByRelayQuery,
  RelayFiringPointAssignment,
} from './application/championshipQueries';

// Module definition
export { championshipModule } from './championship.module';
