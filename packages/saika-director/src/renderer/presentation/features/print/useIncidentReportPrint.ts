import { useState } from 'react';

import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { incidentReportsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { RangeIncidentReportDto } from '@/shared/ipc/contracts';

/**
 * Reads the Range Incident Report `reportId` for printing. `loading` stays true until the read settled; without a
 * report ID nothing is read. A response for a replaced report changes nothing.
 */
export function useIncidentReportPrint(reportId: string | undefined) {
  const [error, setError] = useState<string | null>(null);
  const query = useScopedQuery<RangeIncidentReportDto>(reportId ?? '', {
    fetch: async () => {
      if (!reportId) throw new Error('No Range Incident Report was specified');
      return unwrap(await incidentReportsService.getById({ reportId }));
    },
    setError,
    failure: 'Failed to load the incident report',
  });

  return { report: query.data, loading: query.loading, error };
}
