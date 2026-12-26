// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from '@sasakiuri/saika-rules';

import { championshipService, mqttService, resultsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';

import { applyFiringPointAssignmentPlan, buildFiringPointAssignmentPlan } from './assignmentPlanning';
import { useCompetitionControlStore } from '@/renderer/presentation/stores/domain/competitionControl.store';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import type { useControlAction } from './useControlAction';
import type { CompetitionSelection } from './useCompetitionSelection';
import { reviewLocalRelay, relayContext, type LocalRelay } from './localRelayPlanning';

/** Refresh both halves of the preview after confirmation and again after membership changes. */
async function checkSavedRelay(relay: LocalRelay) {
  const { eventId, championshipId, plan } = relay;
  const [detail, entries, positions, control, standings] = await Promise.all([
    championshipService.getDetail({ id: championshipId }),
    championshipService.getParticipants({ eventId }),
    championshipService.getFiringPointAssignments({ eventId }),
    mqttService.getControlState(),
    resultsService.getByEvent({ eventId }),
  ]);
  const event = unwrap(detail)?.events.find((candidate) => candidate.id === eventId);
  const { participants } = unwrap(entries);
  const snapshot = unwrap(control);
  const saved = buildFiringPointAssignmentPlan({
    relayNumber: plan.relayNumber,
    assignments: unwrap(positions).assignments,
    participants,
    lanes: snapshot.lanes,
  });
  if (event?.eventType !== relay.competitionTypeId || canonicalJson(saved) !== canonicalJson(plan))
    throw new Error('The event, entries or Lanes changed. Reload the event and review the relay again.');
  const savedIds = new Set(unwrap(standings).results.map(({ participantId }) => participantId));
  if (plan.assignments.some(({ athlete }) => savedIds.has(athlete.id)))
    throw new Error('This relay includes athletes with saved results. Review event results or choose another relay.');
  const review = reviewLocalRelay(relay, participants, snapshot);
  if (review.issues.length) throw new Error(review.issues.join(' '));
  return review;
}

/** Never start firing here. An incomplete operation retains its competition for explicit recovery. */
export async function prepareLocalRelay(
  relay: LocalRelay,
  onCreated: (competitionId: string) => void,
): Promise<string> {
  let review = await checkSavedRelay(relay);
  let competitionId = relay.competitionId;
  if (!competitionId) {
    const created = unwrap(
      await mqttService.createCompetition({
        competitionTypeId: relay.competitionTypeId,
        laneIds: review.joinLaneIds,
      }),
    );
    competitionId = created.competitionId;
    onCreated(competitionId);
  }
  if (review.joinLaneIds.length) {
    const joined = unwrap(await mqttService.joinCompetition({ competitionId, laneIds: review.joinLaneIds }));
    const confirmed = new Set(
      joined.commands
        .filter((command) => command.success)
        .flatMap((command) => command.lanes.filter((lane) => lane.status === 'done').map((lane) => lane.laneId)),
    );
    const failed = relay.plan.assignments.filter(
      ({ laneId }) => review.joinLaneIds.includes(laneId) && !confirmed.has(laneId),
    );
    if (!joined.success || failed.length) {
      const points = failed.map(({ firingPointNumber }) => firingPointNumber).join(', ');
      throw new Error(
        'Join incomplete' + (points ? ' at firing points ' + points : '') + '. Check the Lanes and retry setup.',
      );
    }
    review = await checkSavedRelay({ ...relay, competitionId });
    if (review.joinLaneIds.length) throw new Error('Membership is still pending. Check the Lanes and retry setup.');
  }

  const { failedFiringPointNumbers } = await applyFiringPointAssignmentPlan({
    competitionId,
    plan: { ...relay.plan, assignments: review.assignments, totalAssignments: review.assignments.length },
    assignAthlete: (input) => mqttService.assignAthlete(input),
  });
  if (failedFiringPointNumbers.length)
    throw new Error(
      'Assignment failed at firing points ' +
        failedFiringPointNumbers.join(', ') +
        '. Check the Lanes and retry setup.',
    );
  // Commands may queue behind other Lane operations. Verify the actual published identities
  // and current grid before linking a result destination, even when all ACKs succeeded.
  const after = await checkSavedRelay({ ...relay, competitionId });
  if (after.joinLaneIds.length || after.assignments.length)
    throw new Error('Some Lane assignments are still unconfirmed. Verify Lane status and retry setup.');
  return competitionId;
}

type SetupOptions = Pick<CompetitionSelection, 'setSelectedCompetitionId' | 'setSelectedLaneIds'> &
  Pick<ReturnType<typeof useControlAction>, 'runAction'>;

export function useLocalRelaySetup({ runAction, setSelectedCompetitionId, setSelectedLaneIds }: SetupOptions) {
  const addNotification = useNotificationStore((state) => state.addNotification);
  const setResultContext = useCompetitionControlStore((state) => state.setResultContext);
  return async (relay: LocalRelay) => {
    const { competitionId, competitionTypeId, plan } = relay;
    const action = competitionId ? 'Resume setup for' : 'Create a competition for';
    const confirmed = await useConfirmDialogStore
      .getState()
      .openConfirm(
        `${action} ${competitionTypeId}, relay ${plan.relayNumber}? Join the ${plan.totalAssignments} listed Lane(s) and apply their athlete assignments. Check the firing points and names before confirming. Sighting will not start.`,
      );
    if (!confirmed) return;
    await runAction('prepare-relay', async () => {
      const context = relayContext(relay);
      const id = await prepareLocalRelay(relay, (createdId) => {
        useCompetitionControlStore
          .getState()
          .beginRelay(createdId, { ...context, championshipId: relay.championshipId });
        setSelectedCompetitionId(createdId);
      });
      setResultContext(id, context);
      setSelectedCompetitionId(id);
      setSelectedLaneIds(new Set());
      addNotification(
        'success',
        `Relay ${plan.relayNumber} linked. Verify all ${plan.totalAssignments} Lane(s) before sighting.`,
      );
    });
  };
}
