import { useEffect, useState } from 'react';

import { incidentReportsService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { RangeIncidentReportDto } from '@/shared/ipc/contracts';

/**
 * Reads the Range Incident Report `reportId` for printing. `loading` stays true until the read settled; without a
 * report ID nothing is read. A response for a replaced report changes nothing.
 */
export function useIncidentReportPrint(reportId: string | undefined) {
  const [report, setReport] = useState<RangeIncidentReportDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!reportId) {
      setError('No Range Incident Report was specified');
      setLoading(false);
      return;
    }
    let cancelled = false;
    void incidentReportsService
      .getById({ reportId })
      .then((response) => {
        if (cancelled) return;
        setReport(unwrap(response));
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(errorMessage(caught, 'Failed to load the incident report'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reportId]);

  return { report, loading, error };
}
