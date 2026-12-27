// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EventBusProvider } from '@/renderer/events/EventBusProvider';
import { CompetitionControlScreen } from '@/renderer/presentation/features/competition-control/CompetitionControlScreen';
import { SingleOperatorStatus } from '@/renderer/presentation/features/competition-control/SingleOperatorStatus';
import { buildFiringPointAssignmentPlan } from '@/renderer/presentation/features/competition-control/assignmentPlanning';
import {
  reviewLocalRelay,
  type LocalRelay,
} from '@/renderer/presentation/features/competition-control/localRelayPlanning';
import { prepareLocalRelay } from '@/renderer/presentation/features/competition-control/useLocalRelaySetup';
import { supportsLocalAssignment } from '@/renderer/presentation/features/shared/competition/supportedCompetitionTypes';
import { ConfirmDialog } from '@/renderer/presentation/features/shared/common/ConfirmDialog';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useCompetitionControlStore } from '@/renderer/presentation/stores/domain/competitionControl.store';
import { useNavigationStore } from '@/renderer/presentation/stores/ui/navigation.store';
import { championshipService, mqttService, resultsService } from '@/renderer/services';
import type {
  ChampionshipDetailDto,
  DirectorLaneSnapshotDto,
  MqttControlSnapshotDto,
  ParticipantDto,
} from '@/shared/ipc/contracts';
import { TestEventBus } from '../../../../../helpers/renderer/TestEventBus';
import { ok, fail } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const eventId = 'event';
const championshipId = 'local';
const competitionId = 'competition';
const publishedAt = '2026-08-26T00:00:00.000Z';
const detail: ChampionshipDetailDto = {
  id: championshipId,
  name: 'Club meet',
  venue: 'Club',
  createdAt: publishedAt,
  date: '2026-08-26',
  events: [{ id: eventId, name: 'Beam rifle', eventType: 'BR60S', round: 'Qualification', sortOrder: 0 }],
};
const participants: ParticipantDto[] = ['Alex', 'Sam', 'Jo'].map((playerName, sortOrder) => ({
  id: playerName,
  playerName,
  sortOrder,
  affiliation: 'Club',
  logoPath: null,
}));
const assignments = participants.map(({ id }, index) => ({
  id,
  participantId: id,
  relayNumber: index === 2 ? 3 : 2,
  firingPointNumber: index + 1,
}));
const lanes: DirectorLaneSnapshotDto[] = ['a', 'b', 'c'].map((laneId, index) => ({
  laneId,
  firingPointNumber: index + 1,
  laneAlias: 'Lane ' + laneId,
  hardware: { laneId, laneAlias: 'Lane ' + laneId, connection: { status: 'connected' }, appVersion: '1', publishedAt },
  competitionState: null,
  assignment: null,
  score: null,
  lastRawShot: null,
  lastCompetitionShot: null,
  lastSeenAt: publishedAt,
}));
const competition: MqttControlSnapshotDto['competitions'][number] = {
  competitionId,
  competitionTypeId: 'BR60S',
  competitionTypeName: 'Beam rifle',
  discipline: 'BEAM_RIFLE_10M',
  roundName: 'Qualification',
  acc: 'DECIMAL',
  phase: 'NOT_STARTED',
  laneIds: ['a', 'b'],
  shotsPerSeries: 10,
  totalSeries: 6,
  totalShots: 60,
  startedAt: null,
  finishedAt: null,
  publishedAt,
};
const initial: MqttControlSnapshotDto = {
  connected: true,
  brokerUrl: null,
  activeCompetitionId: null,
  lanes,
  competitions: [],
  lastCommand: null,
};
const joined = { ...initial, activeCompetitionId: competitionId, competitions: [competition] };
const relay: LocalRelay = {
  competitionId: null,
  championshipId,
  eventId,
  competitionTypeId: 'BR60S',
  plan: buildFiringPointAssignmentPlan({ participants, assignments, relayNumber: 2, lanes }),
};

function assigned(ids: string[]): MqttControlSnapshotDto {
  return {
    ...joined,
    lanes: lanes.map((lane, index) =>
      ids.includes(lane.laneId)
        ? {
            ...lane,
            assignment: {
              competitionId,
              laneId: lane.laneId,
              athlete: relay.plan.assignments[index]!.athlete,
              assignedAt: publishedAt,
              publishedAt,
            },
          }
        : lane,
    ),
  };
}
function done(laneId: string, action: 'join-competition' | 'assign-athlete' | 'finish-competition' | 'start-sighting') {
  return { commandId: laneId, action, success: true, lanes: [{ laneId, status: 'done' as const }] };
}

const store = useCompetitionControlStore;
let current: MqttControlSnapshotDto;
beforeEach(() => {
  vi.clearAllMocks();
  store.getState().reset();
  useNavigationStore.getState().setActiveScreen('control');
  useChampionshipStore.setState({
    selectedChampionship: detail,
    selectedEventId: eventId,
    participants,
    firingPointAssignments: assignments,
  });
  current = initial;
  vi.mocked(championshipService.getAll).mockResolvedValue(ok({ championships: [detail] }));
  vi.mocked(championshipService.getDetail).mockResolvedValue(ok(detail));
  vi.mocked(championshipService.getParticipants).mockResolvedValue(ok({ participants }));
  vi.mocked(championshipService.getFiringPointAssignments).mockResolvedValue(ok({ assignments }));
  vi.mocked(resultsService.getByEvent).mockResolvedValue(ok({ eventId, results: [] }));
  vi.mocked(mqttService.getControlState).mockImplementation(async () => ok(current));
  vi.mocked(mqttService.createCompetition).mockResolvedValue(ok({ ...competition, laneIds: [] }));
  vi.mocked(mqttService.joinCompetition).mockImplementation(async ({ laneIds }) => {
    current = joined;
    return ok({ success: true, commands: laneIds.map((id) => done(id, 'join-competition')) });
  });
  vi.mocked(mqttService.assignAthlete).mockImplementation(async ({ laneId, athlete }) => {
    current = {
      ...current,
      lanes: current.lanes.map((lane) =>
        lane.laneId === laneId
          ? { ...lane, assignment: { competitionId, laneId, athlete, assignedAt: publishedAt, publishedAt } }
          : lane,
      ),
    };
    return ok(done(laneId, 'assign-athlete'));
  });
});

function renderControl() {
  const bus = new TestEventBus();
  const view = render(
    <EventBusProvider bus={bus}>
      <CompetitionControlScreen />
      <ConfirmDialog />
    </EventBusProvider>,
  );
  return { bus, ...view };
}

function answerConfirmation(name: 'Confirm' | 'Cancel') {
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name }));
}

async function relayAction(name: string) {
  const preview = await screen.findByRole('region', { name: 'Relay setup' });
  return within(preview).findByRole('button', { name });
}

async function controlButton(name: string | RegExp) {
  const button = await screen.findByText(name, { selector: 'button' });
  expect(button).toHaveAccessibleName(name);
  expect(button).toBeVisible();
  return button;
}

describe('Single operator relay', () => {
  it('previews the exact relay, waits for confirmation and links the destination without starting sighting', async () => {
    const { bus } = renderControl();
    expect(screen.queryByText('Prepare relay')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Single operator'));
    const preview = await screen.findByRole('region', { name: 'Relay setup' });
    expect(within(preview).getByText('Alex')).toBeVisible();
    expect(within(preview).queryByText('Jo')).not.toBeInTheDocument();
    const prepare = within(preview).getByRole('button', { name: 'Prepare relay' });
    fireEvent.click(prepare);
    answerConfirmation('Cancel');
    expect(mqttService.createCompetition).not.toHaveBeenCalled();
    fireEvent.click(prepare);
    answerConfirmation('Confirm');
    const sighting = await controlButton(/Start sighting/);
    await waitFor(() => expect(sighting).toBeEnabled());
    expect(mqttService.createCompetition).toHaveBeenCalledWith({ competitionTypeId: 'BR60S', laneIds: ['a', 'b'] });
    expect(mqttService.joinCompetition).toHaveBeenCalledWith({ competitionId, laneIds: ['a', 'b'] });
    expect(mqttService.assignAthlete).toHaveBeenCalledTimes(2);
    expect(store.getState().getResultContext(competitionId)).toEqual({ eventId, relayNumber: 2 });
    expect(mqttService.startSighting).not.toHaveBeenCalled();
    expect(mqttService.startMatch).not.toHaveBeenCalled();
    expect(await controlButton(/EMERGENCY STOP · 3/)).toBeEnabled();
    expect(within(screen.getByRole('region', { name: 'Selected Lane status' })).getByText('Sam')).toBeVisible();

    current = { ...current, competitions: [{ ...competition, phase: 'MATCH' }] };
    act(() => bus.emit('mqttControlStateChanged', current));
    vi.mocked(mqttService.finishCompetition).mockImplementation(async () => {
      current = initial;
      return ok({ ...done('a', 'finish-competition'), resultPublication: { savedCount: 2, errors: [] } });
    });
    fireEvent.click(await controlButton('Finish competition'));
    answerConfirmation('Confirm');
    await waitFor(() =>
      expect(mqttService.finishCompetition).toHaveBeenCalledWith({
        competitionId,
        resultContext: { eventId, relayNumber: 2 },
      }),
    );
    const results = await controlButton('View event results');
    expect(store.getState().getResultContext(competitionId)).toBeNull();
    fireEvent.click(results);
    expect(useNavigationStore.getState()).toMatchObject({ activeScreen: 'tournament', resultsEventId: eventId });
  });

  it('keeps failed setup across a remount and only retries the pending Lane', async () => {
    store.getState().setSingleOperator(true);
    vi.mocked(mqttService.assignAthlete).mockResolvedValueOnce(fail('No response'));
    const view = renderControl();
    fireEvent.click(await relayAction('Prepare relay'));
    answerConfirmation('Confirm');
    expect(await relayAction('Retry relay setup')).toBeEnabled();
    expect(store.getState().getResultContext(competitionId)).toBeNull();
    fireEvent.click(screen.getByLabelText('Single operator'));
    expect(await controlButton(/Start sighting/)).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Apply assignments' })).not.toBeInTheDocument();
    view.unmount();
    useChampionshipStore.getState().reset();
    await store.persist.rehydrate();
    renderControl();
    fireEvent.click(await controlButton('Reload pending relay 2'));
    fireEvent.click(await relayAction('Retry relay setup'));
    answerConfirmation('Confirm');
    await waitFor(() => expect(store.getState().pendingRelays[competitionId]).toBeUndefined());
    expect(mqttService.createCompetition).toHaveBeenCalledOnce();
    expect(mqttService.joinCompetition).toHaveBeenCalledOnce();
    expect(mqttService.assignAthlete).toHaveBeenCalledTimes(3);
    expect(mqttService.assignAthlete).toHaveBeenLastCalledWith(expect.objectContaining({ laneId: 'a' }));
    expect(store.getState().getResultContext(competitionId)).toEqual({ eventId, relayNumber: 2 });
  });

  it('uses the original roster for a manual repair without prematurely linking results', async () => {
    current = joined;
    store.getState().beginRelay(competitionId, { championshipId, eventId, relayNumber: 2 });
    renderControl();
    const name = await screen.findByLabelText('Athlete name');
    fireEvent.change(name, { target: { value: 'Alex' } });
    fireEvent.click(await controlButton('Assign athlete'));
    await waitFor(() =>
      expect(mqttService.assignAthlete).toHaveBeenCalledWith({
        competitionId,
        laneId: 'a',
        athlete: relay.plan.assignments[0]!.athlete,
      }),
    );
    expect(store.getState().getResultContext(competitionId)).toBeNull();
    expect(await controlButton(/Start sighting/)).toBeDisabled();
  });

  it('stops before assignment on a missing join ACK and only rejoins the missing Lane', async () => {
    vi.mocked(mqttService.joinCompetition).mockResolvedValueOnce(
      ok({ success: true, commands: [done('a', 'join-competition')] }),
    );
    const created = vi.fn();
    await expect(prepareLocalRelay(relay, created)).rejects.toThrow('firing points 2');
    expect(mqttService.assignAthlete).not.toHaveBeenCalled();
    current = { ...joined, competitions: [{ ...competition, pendingJoinLaneIds: ['b'] }] };
    await prepareLocalRelay({ ...relay, competitionId }, created);
    expect(mqttService.joinCompetition).toHaveBeenLastCalledWith({ competitionId, laneIds: ['b'] });
    expect(created).toHaveBeenCalledExactlyOnceWith(competitionId);
  });

  it('does not accept stale previews, saved results, unconfirmed identities or post-join changes', async () => {
    vi.mocked(championshipService.getFiringPointAssignments).mockResolvedValueOnce(ok({ assignments: [] }));
    await expect(prepareLocalRelay(relay, vi.fn())).rejects.toThrow('changed');
    vi.mocked(resultsService.getByEvent).mockResolvedValueOnce(
      ok({ eventId, results: [{ participantId: 'Sam' }] }) as Awaited<ReturnType<typeof resultsService.getByEvent>>,
    );
    await expect(prepareLocalRelay(relay, vi.fn())).rejects.toThrow('saved results');
    expect(mqttService.createCompetition).not.toHaveBeenCalled();
    vi.mocked(mqttService.assignAthlete).mockResolvedValueOnce(ok(done('a', 'assign-athlete')));
    await expect(prepareLocalRelay(relay, vi.fn())).rejects.toThrow('unconfirmed');
    current = assigned(['a', 'b']);
    vi.mocked(championshipService.getParticipants)
      .mockResolvedValueOnce(ok({ participants }))
      .mockResolvedValueOnce(ok({ participants: [] }));
    await expect(prepareLocalRelay({ ...relay, competitionId }, vi.fn())).rejects.toThrow('changed');
  });

  it('prioritizes offline, missing and pending Lane reports over the estimated countdown', () => {
    const activeCompetition: typeof competition = {
      ...competition,
      phase: 'SIGHTING',
      activeTimer: {
        timerScope: 'STAGE',
        timerStartAt: publishedAt,
        timerDurationSeconds: 600,
        stageIndex: 0,
        seriesIndex: null,
      },
    };
    const competitionLanes: DirectorLaneSnapshotDto[] = lanes.slice(0, 2).map((lane) => ({
      ...lane,
      competitionState: {
        competitionId,
        laneId: lane.laneId,
        sessionId: lane.laneId,
        phase: 'SIGHTING',
        currentStage: { index: 0, name: 'Sighting', scored: false, totalSeries: 1 },
        currentSeries: { index: 0, shotsRecorded: 0, maxShots: 0 },
        publishedAt,
      },
    }));
    const selection = { activeCompetition, competitionLanes };
    const props = { selection, snapshot: joined, context: null };
    const view = render(<SingleOperatorStatus {...props} />);
    expect(screen.getByText(/^Est\./)).toBeVisible();
    for (const changed of [
      { ...selection, activeCompetition: { ...activeCompetition, pendingSightingLaneIds: ['a'] } },
      { ...selection, competitionLanes: lanes.slice(0, 2) },
    ]) {
      view.rerender(<SingleOperatorStatus {...props} selection={changed} />);
      expect(screen.getByText('Check Lanes')).toBeVisible();
      expect(screen.queryByText(/^Est\./)).toBeNull();
    }
    view.rerender(<SingleOperatorStatus {...props} snapshot={{ ...joined, connected: false }} />);
    expect(screen.getByText('Disconnected')).toBeVisible();
    expect(screen.queryByText(/^Est\./)).toBeNull();
  });

  it('blocks disconnected hardware, conflicting membership, non-starters, duplicate athletes and partial plans', () => {
    const review = (snapshot: MqttControlSnapshotDto) => reviewLocalRelay(relay, participants, snapshot).issues;
    expect(review({ ...initial, connected: false })).toContain('Connect to the broker first.');
    expect(review({ ...initial, lanes: [] })).toContain('Firing point 1: check the target connection.');
    expect(review(joined)).toContain('Firing point 2: already in another competition.');
    expect(
      reviewLocalRelay(
        relay,
        participants.map((p) => ({ ...p, entryStatus: 'DNS' })),
        initial,
      ).issues,
    ).toHaveLength(2);
    const first = relay.plan.assignments[0]!;
    for (const rows of [[first], [first, first]]) {
      expect(
        reviewLocalRelay({ ...relay, plan: { ...relay.plan, assignments: rows } }, participants, initial).issues,
      ).not.toHaveLength(0);
    }
    expect(supportsLocalAssignment('AR60')).toBe(true);
    for (const code of ['AR60_FINAL', 'APMIX30', 'R3P60_ELIMINATION', 'custom'])
      expect(supportsLocalAssignment(code)).toBe(false);
  });
});
