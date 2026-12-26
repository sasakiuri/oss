// SPDX-License-Identifier: Apache-2.0
import { useIncidentSignal } from '@/renderer/presentation/hooks/useIncidentSignal';
import { mqttService } from '@/renderer/services/mqttService';
import type { QualificationMalfunctionSignalDto } from '@/shared/ipc/contracts';

import type { IncidentReportDialogProps } from './IncidentReportDialogProps';

/** The possible-malfunction signal; a declaration leaves out a blank message and trims the others. */
export function useQualificationMalfunctionSignalControl({
  isOpen,
  onActiveChange,
}: Pick<IncidentReportDialogProps, 'isOpen' | 'onActiveChange'>) {
  const signal = useIncidentSignal<QualificationMalfunctionSignalDto>({
    isOpen,
    onActiveChange,
    get: () => mqttService.getQualificationMalfunctionSignal(),
    idOf: (value) => value.signalId,
    clearById: (signalId) => mqttService.clearQualificationMalfunctionSignal({ signalId }),
  });

  const declareMalfunction = () =>
    signal.declare(() => {
      const normalizedMessage = signal.message.trim();
      return mqttService.declareQualificationMalfunction({
        ...(normalizedMessage ? { message: normalizedMessage } : {}),
      });
    });

  return { ...signal, declareMalfunction };
}
