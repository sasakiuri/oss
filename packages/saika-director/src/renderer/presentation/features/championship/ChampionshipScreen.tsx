import { useState, useCallback, useMemo } from 'react';
import { ArrowLeft, CalendarDays, MapPin, PackageOpen, Pencil, Target } from 'lucide-react';
import { Button } from '../shared/common/Button';
import { Card } from '../shared/common/Card';
import { SectionTabPanel, SectionTabs, visibleSectionTabs } from '../shared/common/SectionTabs';
import { PageHeader } from '../shared/layout/PageHeader';
import { ChampionshipList } from './components/ChampionshipList';
import { ChampionshipForm } from './components/ChampionshipForm';
import { EventList } from './components/EventList';
import { EventForm } from './components/EventForm';
import { RosterImportDialog } from './components/RosterImportDialog';
import { EquipmentRegistryPanel } from '../equipment-registry/EquipmentRegistryPanel';
import { EstChampionshipInspectionPanel } from '../est-championship-inspections/EstChampionshipInspectionPanel';
import { ResultsBookPanel } from '../results-books/ResultsBookPanel';
import { eventWorkspaceTabs, type EventTab, type EventWorkspaceContext } from './eventWorkspaceTabs';
import { useChampionshipScreenCommands, type ChampionshipScreenNavigation } from './useChampionshipScreenCommands';
import { BallotDeskPanel } from '../ballot-desk/BallotDeskPanel';
import { ReceiptDeskPanel } from '../receipt-desk/ReceiptDeskPanel';
import { AthleteSanctionsPanel } from '../athlete-sanctions';
import { useChampionshipStore } from '../../stores/domain/championship.store';
import { useChampionshipActions } from '../../hooks/useChampionshipActions';
import type { ChampionshipDto, EventDto } from '@/shared/ipc/contracts';

type View = 'list' | 'create' | 'edit' | 'detail' | 'receipts' | 'ballots';

export function ChampionshipScreen() {
  const [view, setView] = useState<View>('list');
  const [editTarget, setEditTarget] = useState<ChampionshipDto | null>(null);
  const [showEventForm, setShowEventForm] = useState(false);
  const [editEventTarget, setEditEventTarget] = useState<EventDto | null>(null);
  const [rosterImportEventId, setRosterImportEventId] = useState<string | null>(null);
  const [eventTab, setEventTab] = useState<EventTab>('participants');

  const selectedChampionship = useChampionshipStore((s) => s.selectedChampionship);
  const selectedEventId = useChampionshipStore((s) => s.selectedEventId);
  const participants = useChampionshipStore((s) => s.participants);
  const firingPointAssignments = useChampionshipStore((s) => s.firingPointAssignments);

  const championshipActions = useChampionshipActions();
  const { loadParticipants, loadFiringPointAssignments, setSelectedEventId } = championshipActions;

  const navigation = useMemo<ChampionshipScreenNavigation>(
    () => ({
      showList: () => setView('list'),
      showDetail: () => setView('detail'),
      closeChampionshipEdit: () => {
        setView('detail');
        setEditTarget(null);
      },
      hideEventForm: () => setShowEventForm(false),
      closeEventForm: () => {
        setShowEventForm(false);
        setEditEventTarget(null);
      },
    }),
    [],
  );
  const commands = useChampionshipScreenCommands({
    actions: championshipActions,
    selectedChampionship,
    selectedEventId,
    participants,
    editTarget,
    editEventTarget,
    navigation,
  });

  const handleEventSelect = useCallback(
    async (eventId: string) => {
      setSelectedEventId(eventId);
      setEventTab('participants');
      await Promise.all([loadParticipants(eventId), loadFiringPointAssignments(eventId)]);
    },
    [loadParticipants, loadFiringPointAssignments, setSelectedEventId],
  );

  const handleEventEdit = useCallback((event: EventDto) => {
    setEditEventTarget(event);
    setShowEventForm(true);
  }, []);

  const handleBack = useCallback(() => {
    setView('list');
    setSelectedEventId(null);
    setEventTab('participants');
  }, [setSelectedEventId]);

  const selectedEvent = selectedChampionship?.events.find((event) => event.id === selectedEventId);
  const eventWorkspace: EventWorkspaceContext | null =
    selectedChampionship && selectedEventId
      ? {
          championshipId: selectedChampionship.id,
          eventId: selectedEventId,
          event: selectedEvent,
          participants,
          firingPointAssignments,
          saveParticipants: commands.saveEventParticipants,
          saveAssignments: commands.saveEventAssignments,
          openRosterImport: setRosterImportEventId,
          loadFiringPointAssignments,
        }
      : null;

  return (
    <div className="min-h-full">
      {rosterImportEventId && (
        <RosterImportDialog
          eventId={rosterImportEventId}
          onClose={() => setRosterImportEventId(null)}
          onReload={async () => {
            const result = await loadParticipants(rosterImportEventId);
            if (!result.success) throw new Error(result.error.message);
          }}
        />
      )}
      {view === 'list' && (
        <ChampionshipList
          onOpenBallotDesk={() => setView('ballots')}
          onOpenReceiptDesk={() => setView('receipts')}
          onSelect={commands.openChampionship}
          onCreate={() => setView('create')}
        />
      )}

      {view === 'ballots' && <BallotDeskPanel onBack={() => setView('list')} />}
      {view === 'receipts' && <ReceiptDeskPanel onBack={() => setView('list')} />}

      {view === 'create' && (
        <div className="min-h-full">
          <PageHeader
            title="New championship"
            actions={
              <Button variant="secondary" size="sm" onClick={() => setView('list')}>
                <ArrowLeft size={16} aria-hidden="true" />
                Championships
              </Button>
            }
          />
          <div className="p-5">
            <Card className="max-w-xl">
              <ChampionshipForm onSubmit={commands.submitNewChampionship} onCancel={() => setView('list')} />
            </Card>
          </div>
        </div>
      )}

      {view === 'edit' && editTarget && (
        <div className="min-h-full">
          <PageHeader title="Edit championship" description={editTarget.name} />
          <div className="p-5">
            <Card className="max-w-xl">
              <ChampionshipForm
                championship={editTarget}
                onSubmit={commands.submitChampionshipEdit}
                onCancel={navigation.closeChampionshipEdit}
              />
            </Card>
          </div>
        </div>
      )}

      {view === 'detail' && selectedChampionship && (
        <div className="min-h-full">
          <PageHeader
            title={selectedChampionship.name}
            description={
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="inline-flex items-center gap-1.5">
                  <CalendarDays size={14} aria-hidden="true" />
                  {selectedChampionship.date}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MapPin size={14} aria-hidden="true" />
                  {selectedChampionship.venue}
                </span>
              </span>
            }
            actions={
              <>
                <Button variant="secondary" size="sm" onClick={handleBack}>
                  <ArrowLeft size={16} aria-hidden="true" />
                  Championships
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setEditTarget(selectedChampionship);
                    setView('edit');
                  }}
                >
                  <Pencil size={16} aria-hidden="true" />
                  Edit details
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={commands.exportingEvidence}
                  onClick={() => void commands.exportEvidence()}
                >
                  <PackageOpen size={16} aria-hidden="true" />
                  {commands.exportingEvidence ? 'Exporting…' : 'Export evidence'}
                </Button>
              </>
            }
          />

          <div className="grid items-start gap-4 p-5 lg:grid-cols-[14rem_minmax(0,1fr)]">
            <aside className="overflow-hidden rounded-sm border border-vscode-border bg-vscode-bg-light">
              <EventList
                events={selectedChampionship.events}
                selectedEventId={selectedEventId}
                onSelect={handleEventSelect}
                onAdd={() => {
                  setEditEventTarget(null);
                  setShowEventForm(true);
                }}
                onEdit={handleEventEdit}
                onDelete={commands.confirmAndDeleteEvent}
              />
            </aside>

            {showEventForm ? (
              <section className="max-w-xl overflow-hidden rounded-sm border border-vscode-border bg-vscode-bg-light">
                <EventForm
                  event={editEventTarget ?? undefined}
                  onSubmit={editEventTarget ? commands.submitEventEdit : commands.submitNewEvent}
                  onCancel={navigation.closeEventForm}
                />
              </section>
            ) : eventWorkspace ? (
              <section className="min-w-0 overflow-hidden rounded-sm border border-vscode-border bg-vscode-bg-light">
                <SectionTabs<EventTab>
                  label="Event workspace"
                  prefix="event"
                  value={eventTab}
                  onChange={setEventTab}
                  tabs={visibleSectionTabs(eventWorkspaceTabs, eventWorkspace)}
                />
                {eventWorkspaceTabs
                  .filter((tab) => tab.id === eventTab)
                  .map((tab) => (
                    <SectionTabPanel key={tab.id} prefix="event" id={tab.id} className="p-4">
                      {tab.render(eventWorkspace)}
                    </SectionTabPanel>
                  ))}
              </section>
            ) : (
              <section className="flex min-h-28 items-start gap-3 border-y border-vscode-border px-4 py-5">
                <Target size={17} aria-hidden="true" className="mt-0.5 shrink-0 text-vscode-dimmed" />
                <div>
                  <p className="text-[13px] font-medium text-vscode-text">
                    {selectedChampionship.events.length > 0 ? 'Select an event' : 'No event selected'}
                  </p>
                  <p className="mt-1 text-xs text-vscode-text-muted">
                    {selectedChampionship.events.length > 0
                      ? 'The entry list, firing-point assignment, incident reports and results will open here.'
                      : 'Add an event from the panel on the left.'}
                  </p>
                </div>
              </section>
            )}
          </div>
          <section aria-label="Championship records" className="px-5 pb-5">
            <h3 className="mb-3 text-sm font-semibold text-vscode-text">Championship records</h3>
            <details className="operation-section">
              <summary>Target inspections</summary>
              <EstChampionshipInspectionPanel
                key={`est-inspection:${selectedChampionship.id}`}
                championshipId={selectedChampionship.id}
              />
            </details>
            <details className="operation-section">
              <summary>Athlete sanctions</summary>
              <AthleteSanctionsPanel
                key={`athlete-sanctions:${selectedChampionship.id}`}
                championshipId={selectedChampionship.id}
              />
            </details>
            <details className="operation-section">
              <summary>Results Book</summary>
              <ResultsBookPanel
                key={`results-book:${selectedChampionship.id}`}
                championshipId={selectedChampionship.id}
              />
            </details>
            <details className="operation-section">
              <summary>Equipment register</summary>
              <EquipmentRegistryPanel key={selectedChampionship.id} championshipId={selectedChampionship.id} />
            </details>
          </section>
        </div>
      )}
    </div>
  );
}
