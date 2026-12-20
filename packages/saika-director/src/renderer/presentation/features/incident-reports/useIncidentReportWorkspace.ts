import { useCallback, useEffect, useMemo, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { boardService, incidentReportsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type {
  AppendIncidentReportEntryPayload,
  CreateRangeIncidentReportPayload,
  IncidentReportEventStatusDto,
} from '@/shared/ipc/contracts';

/**
 * Owns an event's Range Incident Report workspace: the status query, the selected report (the newest active one
 * unless the selected one is still listed), whether the creation form is open, and the commands. Responses for an
 * earlier visit or an unmounted panel are ignored. A saved report or entry reloads the event; the creation and entry
 * commands share one busy flag, and every failure shows in one error.
 */
export function useIncidentReportWorkspace(eventId: string) {
  const [status, setStatus] = useState<IncidentReportEventStatusDto | null>(null);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [loading, setLoading] = useState(true);
  const { busy: saving, error, setError, run } = useAsyncAction();
  // Identity distinguishes separate visits to the same event (A -> B -> A) and unmounting.
  const visit = useMemo(() => ({ active: false, requestId: 0 }), [eventId]);

  const loadStatus = useCallback(async () => {
    if (!visit.active) return;
    const requestId = ++visit.requestId;
    const isCurrent = () => visit.active && requestId === visit.requestId;
    setLoading(true);
    setError(null);
    try {
      const loaded = unwrap(await incidentReportsService.listByEvent({ eventId }));
      if (!isCurrent()) return;
      setStatus(loaded);
      setSelectedReportId((current) => {
        if (current && loaded.reports.some((report) => report.id === current)) return current;
        return [...loaded.reports].reverse().find((report) => !report.voided)?.id ?? loaded.reports.at(-1)?.id ?? null;
      });
    } catch (caught) {
      if (!isCurrent()) return;
      setError(errorMessage(caught, 'Failed to load Range Incident Reports'));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [eventId, setError, visit]);

  useEffect(() => {
    visit.active = true;
    setSelectedReportId(null);
    setShowCreate(false);
    void loadStatus();
    return () => {
      visit.active = false;
      visit.requestId += 1;
    };
  }, [loadStatus, visit]);

  const selectedReport = useMemo(
    () => status?.reports.find((report) => report.id === selectedReportId) ?? null,
    [selectedReportId, status],
  );

  const createReport = useCallback(
    async (payload: CreateRangeIncidentReportPayload) => {
      await run(async () => {
        let created;
        try {
          created = unwrap(await incidentReportsService.create(payload));
        } catch (caught) {
          if (!visit.active) return;
          throw caught;
        }
        if (!visit.active) return;
        setSelectedReportId(created.id);
        setShowCreate(false);
        await loadStatus();
      }, 'Failed to create the Range Incident Report');
    },
    [loadStatus, run, visit],
  );

  const appendEntry = useCallback(
    (payload: AppendIncidentReportEntryPayload): Promise<boolean> =>
      run(async () => {
        try {
          unwrap(await incidentReportsService.appendEntry(payload));
        } catch (caught) {
          if (!visit.active) return;
          throw caught;
        }
        if (!visit.active) return;
        await loadStatus();
      }, 'Failed to append the incident-report entry'),
    [loadStatus, run, visit],
  );

  const openPrint = useCallback(
    async (reportId: string) => {
      if (!visit.active) return;
      setError(null);
      try {
        unwrap(await boardService.openIncidentReportPrint({ reportId }));
      } catch (caught) {
        if (!visit.active) return;
        setError(errorMessage(caught, 'Failed to open the incident-report print view'));
      }
    },
    [setError, visit],
  );

  return {
    status,
    selectedReportId,
    setSelectedReportId,
    selectedReport,
    showCreate,
    setShowCreate,
    loading,
    saving,
    error,
    loadStatus,
    createReport,
    appendEntry,
    openPrint,
  };
}
