// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';

import { useIncidentSignal } from '@/renderer/presentation/hooks/useIncidentSignal';
import { mqttService } from '@/renderer/services/mqttService';
import type { DeclareEstComplaintInput, EstComplaintContextDto, EstComplaintSignalDto } from '@/shared/ipc/contracts';

import type { IncidentReportDialogProps } from './IncidentReportDialogProps';

/**
 * The EST complaint signal with the chosen issue. While the dialog is open and no complaint is active, the current
 * complaint context is polled every second for the procedure preview, one request at a time.
 */
export function useEstComplaintSignalControl({
  isOpen,
  onActiveChange,
}: Pick<IncidentReportDialogProps, 'isOpen' | 'onActiveChange'>) {
  const signal = useIncidentSignal<EstComplaintSignalDto>({
    isOpen,
    onActiveChange,
    get: () => mqttService.getEstComplaintSignal(),
    idOf: (value) => value.signalId,
    clearById: (signalId) => mqttService.clearEstComplaintSignal({ signalId }),
  });
  const [issue, setIssue] = useState<DeclareEstComplaintInput['issue']>('SHOT_VALUE');
  const [preview, setPreview] = useState<EstComplaintContextDto | null>(null);
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const status = signal.state?.status;

  useEffect(() => {
    if (!isOpen || status === 'ACTIVE') return;
    let disposed = false;
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      try {
        const context = await mqttService.getEstComplaintContext();
        if (!disposed) {
          setPreview(context);
          setPreviewUnavailable(false);
        }
      } catch {
        if (!disposed) {
          setPreview(null);
          setPreviewUnavailable(true);
        }
      } finally {
        pending = false;
      }
    };
    setPreview(null);
    void load();
    const timer = setInterval(() => void load(), 1_000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [isOpen, status]);

  const raiseComplaint = () =>
    signal.declare(() => {
      const normalizedMessage = signal.message.trim();
      return mqttService.declareEstComplaint({
        issue,
        ...(normalizedMessage ? { message: normalizedMessage } : {}),
      });
    });

  return { ...signal, issue, setIssue, preview, previewUnavailable, raiseComplaint };
}
