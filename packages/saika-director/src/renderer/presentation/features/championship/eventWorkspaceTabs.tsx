import type { ComponentProps } from 'react';

import type { EventDto, FiringPointAssignmentDto, ParticipantDto } from '@/shared/ipc/contracts';

import { AdjudicationCasesPanel } from '../adjudication-cases';
import { OutdoorEliminationPlanningPanel } from '../elimination-planning/OutdoorEliminationPlanningPanel';
import { IncidentReportsView } from '../incident-reports/IncidentReportsView';
import { PostCompetitionEquipmentControlPanel } from '../post-competition-equipment-control/PostCompetitionEquipmentControlPanel';
import { ProtestsPanel } from '../protests';
import { RangeInterruptionsPanel } from '../range-interruptions';
import { ResultsWorkspace } from '../results/ResultsWorkspace';
import type { SectionTab } from '../shared/common/SectionTabs';
import { TargetExaminationsPanel } from '../target-examinations';

import { FiringPointAssignmentEditor } from './components/FiringPointAssignmentEditor';
import { ParticipantEditor } from './components/ParticipantEditor';

/** What the event workspace tabs of the selected event render from. */
export interface EventWorkspaceContext {
  championshipId: string;
  eventId: string;
  event: EventDto | undefined;
  participants: ParticipantDto[];
  firingPointAssignments: FiringPointAssignmentDto[];
  saveParticipants: ComponentProps<typeof ParticipantEditor>['onSave'];
  saveAssignments: ComponentProps<typeof FiringPointAssignmentEditor>['onSave'];
  openRosterImport: (eventId: string) => void;
  loadFiringPointAssignments: (eventId: string) => Promise<unknown>;
}

const eventWorkspaceTabTable = [
  {
    id: 'participants',
    label: 'Participants',
    render: ({ eventId, event, participants, saveParticipants, openRosterImport }) => (
      <ParticipantEditor
        key={eventId}
        participants={participants}
        mixedTeamEntries={event?.teamFormat === 'MIXED_PAIR' && event.round === 'Qualification'}
        onSave={saveParticipants}
        onOpenRosterImport={() => openRosterImport(eventId)}
      />
    ),
  },
  {
    id: 'assignments',
    label: 'Firing-Point Assignment',
    render: ({ eventId, event, participants, firingPointAssignments, saveAssignments, loadFiringPointAssignments }) => (
      <FiringPointAssignmentEditor
        key={eventId}
        assignments={firingPointAssignments}
        participants={participants}
        onSave={saveAssignments}
        eventId={eventId}
        competitionTypeId={event?.eventType ?? ''}
        round={event?.round}
        onAssignmentsApplied={async () => {
          await loadFiringPointAssignments(eventId);
        }}
      />
    ),
  },
  {
    id: 'elimination',
    label: 'Elimination Plan',
    visible: ({ event }) => event?.round === 'Elimination',
    render: ({ eventId }) => <OutdoorEliminationPlanningPanel key={eventId} eventId={eventId} />,
  },
  {
    id: 'results',
    label: 'Results',
    render: ({ eventId, event }) => <ResultsWorkspace eventId={eventId} eventName={event?.name} round={event?.round} />,
  },
  {
    id: 'examinations',
    label: 'Target Examination',
    render: ({ eventId }) => (
      <TargetExaminationsPanel key={eventId} primaryScope={{ scopeType: 'EVENT', scopeId: eventId }} />
    ),
  },
  {
    id: 'interruptions',
    label: 'Interruptions',
    render: ({ eventId }) => (
      <RangeInterruptionsPanel key={eventId} primaryScope={{ scopeType: 'EVENT', scopeId: eventId }} />
    ),
  },
  {
    id: 'incidents',
    label: 'Incidents',
    render: ({ eventId, event, participants }) => (
      <IncidentReportsView key={eventId} eventId={eventId} eventName={event?.name} participants={participants} />
    ),
  },
  {
    id: 'protests',
    label: 'Protests',
    render: ({ eventId }) => <ProtestsPanel key={eventId} scopeId={eventId} />,
  },
  {
    id: 'cases',
    label: 'Cases',
    render: ({ eventId }) => <AdjudicationCasesPanel key={eventId} eventId={eventId} />,
  },
  {
    id: 'equipment-control',
    label: 'Equipment Control',
    render: ({ championshipId, eventId, participants }) => (
      <PostCompetitionEquipmentControlPanel
        key={eventId}
        championshipId={championshipId}
        eventId={eventId}
        participants={participants}
      />
    ),
  },
] as const satisfies readonly SectionTab<string, EventWorkspaceContext>[];

export type EventTab = (typeof eventWorkspaceTabTable)[number]['id'];

/** The event workspace tabs in their display order. */
export const eventWorkspaceTabs: readonly SectionTab<EventTab, EventWorkspaceContext>[] = eventWorkspaceTabTable;
