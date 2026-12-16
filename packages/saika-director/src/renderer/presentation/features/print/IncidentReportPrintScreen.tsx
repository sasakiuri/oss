import { useCallback } from 'react';

import type { BoardWindowConfig } from '@/shared/types/BoardWindowConfig';
import { IncidentReportSheet } from './components/IncidentReportSheet';
import { useIncidentReportPrint } from './useIncidentReportPrint';

interface IncidentReportPrintScreenProps {
  config: BoardWindowConfig;
}

export function IncidentReportPrintScreen({ config }: IncidentReportPrintScreenProps) {
  const { report, loading, error } = useIncidentReportPrint(config.reportId);

  const print = useCallback(() => window.print(), []);
  const close = useCallback(() => window.close(), []);

  if (loading) return <PrintMessage message="Loading Range Incident Report…" />;
  if (error || !report)
    return <PrintMessage message={error ?? 'Range Incident Report was not found'} onClose={close} />;

  return (
    <div className="print-container">
      <div className="print-preview-controls no-print">
        <button className="rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700" onClick={print}>
          Print
        </button>
        <button className="rounded bg-gray-600 px-4 py-2 text-white hover:bg-gray-700" onClick={close}>
          Close
        </button>
      </div>
      <IncidentReportSheet report={report} />
    </div>
  );
}

function PrintMessage({ message, onClose }: { message: string; onClose?: () => void }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-white text-gray-600">
      <p className="text-lg">{message}</p>
      {onClose && (
        <button className="mt-4 rounded bg-gray-600 px-4 py-2 text-white hover:bg-gray-700" onClick={onClose}>
          Close
        </button>
      )}
    </div>
  );
}
