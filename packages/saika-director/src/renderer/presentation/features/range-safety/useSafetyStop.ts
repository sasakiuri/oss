import { useCallback, useMemo, useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { mqttService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { DirectorLaneSnapshotDto, SafetyStopAuditEntryDto } from '@/shared/ipc/contracts';

import {
  DEFAULT_CLEARANCE_DRAFT,
  laneClearance,
  laneClearanceReady,
  stoppedLaneGroups,
  type LaneClearanceDraft,
} from './safetyStopRules';

// The same STOP id can cover a Lane that stops again while another Lane remains stopped.
function clearanceScope(lane: DirectorLaneSnapshotDto) {
  const athlete = lane.assignment?.athlete;
  return JSON.stringify([lane.safetyState?.safetyStopId, lane.safetyState?.stoppedAt, athlete?.id, athlete?.name]);
}

type ScopedDraft = LaneClearanceDraft & { scope: string };

const noAudit: readonly SafetyStopAuditEntryDto[] = [];

/**
 * Owns the safety STOP and clearance commands of the target Lanes, the per-Lane clearance drafts and the command
 * audit. Results and failures are reported as notifications.
 */
export function useSafetyStop(targetLanes: readonly DirectorLaneSnapshotDto[]) {
  const addNotification = useNotificationStore((state) => state.addNotification);
  const [clearanceDrafts, setClearanceDrafts] = useState<Record<string, ScopedDraft>>({});
  const [busy, setBusy] = useState<'stop' | 'clear' | null>(null);
  const stoppedGroups = useMemo(() => stoppedLaneGroups(targetLanes), [targetLanes]);
  const scopes = useMemo(
    () =>
      new Map(stoppedGroups.flatMap(([, lanes]) => lanes.map((lane) => [lane.laneId, clearanceScope(lane)] as const))),
    [stoppedGroups],
  );
  // Drop superseded checks before rendering the count, even on a return to the previous assignment.
  const stale = Object.keys(clearanceDrafts).filter((id) => clearanceDrafts[id]?.scope !== scopes.get(id));
  if (stale.length) {
    const next = { ...clearanceDrafts };
    for (const id of stale) delete next[id];
    setClearanceDrafts(next);
  }
  const auditQuery = useScopedQuery<SafetyStopAuditEntryDto[]>('audit', {
    fetch: async () => unwrap(await mqttService.getSafetyStopAudit({})),
    // Audit availability must not disable the emergency control surface.
    setError: () => undefined,
  });
  const refreshAudit = auditQuery.reload;

  const activate = useCallback(
    async (reason: string, officialName: string) => {
      const normalizedReason = reason.trim();
      const normalizedOfficial = officialName.trim();
      if (!normalizedReason || !normalizedOfficial) {
        addNotification('error', 'Safety STOP requires a reason and responsible official');
        return;
      }

      const existingId = stoppedGroups[0]?.[0];
      const safetyStopId = existingId ?? crypto.randomUUID();
      const laneIds = targetLanes.filter((lane) => lane.safetyState?.status !== 'STOPPED').map((lane) => lane.laneId);
      if (laneIds.length === 0) return;

      setBusy('stop');
      try {
        const result = unwrap(
          await mqttService.activateSafetyStop({
            safetyStopId,
            laneIds,
            reason: normalizedReason,
            officialName: normalizedOfficial,
          }),
        );
        const completed = result.commands.filter((command) => command.success).length;
        addNotification(
          result.success ? 'success' : 'error',
          `Safety STOP acknowledged by ${completed}/${laneIds.length} Lane(s)`,
        );
        await refreshAudit();
      } catch (caught) {
        addNotification('error', errorMessage(caught, 'Failed to issue the safety STOP'));
      } finally {
        setBusy(null);
      }
    },
    [addNotification, refreshAudit, stoppedGroups, targetLanes],
  );

  const updateClearanceDraft = useCallback(
    (laneId: string, patch: Partial<LaneClearanceDraft>) => {
      const scope = scopes.get(laneId);
      if (!scope) return;
      setClearanceDrafts((current) => ({
        ...current,
        [laneId]: { ...DEFAULT_CLEARANCE_DRAFT, ...current[laneId], ...patch, scope },
      }));
    },
    [scopes],
  );

  const clear = useCallback(
    async (
      safetyStopId: string,
      group: readonly DirectorLaneSnapshotDto[],
      clearanceReason: string,
      officialName: string,
    ) => {
      const normalizedReason = clearanceReason.trim();
      const normalizedOfficial = officialName.trim();
      const verified = group.flatMap((lane) => {
        const draft = clearanceDrafts[lane.laneId];
        return draft && laneClearanceReady(lane, draft) ? [{ lane, draft }] : [];
      });
      if (verified.length === 0 || !normalizedReason || !normalizedOfficial) return;

      setBusy('clear');
      try {
        const response = await mqttService.clearSafetyStop({
          safetyStopId,
          clearanceReason: normalizedReason,
          officialName: normalizedOfficial,
          laneClearances: verified.map(({ lane, draft }) => laneClearance(lane, draft, normalizedOfficial)),
        });
        const result = unwrap(response);
        const completed = result.commands.filter((command) => command.success).length;
        addNotification(
          result.success ? 'success' : 'error',
          `Safety latch cleared on ${completed}/${verified.length} verified Lane(s); competition timers remain stopped`,
        );
        const cleared = new Set(
          result.commands
            .filter((command) => command.success)
            .flatMap((command) => command.lanes.map((lane) => lane.laneId)),
        );
        setClearanceDrafts((current) => {
          const next = { ...current };
          for (const { lane, draft } of verified) {
            if ((result.success || cleared.has(lane.laneId)) && next[lane.laneId]?.scope === draft.scope)
              delete next[lane.laneId];
          }
          return next;
        });
        await refreshAudit();
      } catch (caught) {
        addNotification('error', errorMessage(caught, 'Failed to clear the safety latch'));
      } finally {
        setBusy(null);
      }
    },
    [addNotification, clearanceDrafts, refreshAudit],
  );

  return {
    audit: auditQuery.data ?? noAudit,
    busy,
    stoppedGroups,
    clearanceDrafts,
    updateClearanceDraft,
    activate,
    clear,
  };
}
