// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useIncidentSignal } from '@/renderer/presentation/hooks/useIncidentSignal';
import { mqttService } from '@/renderer/services/mqttService';
import type { RangeOfficerRequestDto, RequestRangeOfficerInput } from '@/shared/ipc/contracts';

import type { IncidentReportDialogProps } from './IncidentReportDialogProps';

/** The Range Officer request signal with the chosen reason; the request keeps the message as typed. */
export function useRangeOfficerRequestControl({
  isOpen,
  onActiveChange,
}: Pick<IncidentReportDialogProps, 'isOpen' | 'onActiveChange'>) {
  const [category, setCategory] = useState<RequestRangeOfficerInput['category']>('ASSISTANCE');
  const signal = useIncidentSignal<RangeOfficerRequestDto>({
    isOpen,
    onActiveChange,
    get: () => mqttService.getRangeOfficerRequest(),
    idOf: (request) => request.requestId,
    clearById: (requestId) => mqttService.clearRangeOfficerRequest({ requestId }),
  });

  // Only a blank message is left out.
  const request = () =>
    signal.declare(() =>
      mqttService.requestRangeOfficer({ category, ...(signal.message.trim() ? { message: signal.message } : {}) }),
    );

  return { ...signal, category, setCategory, request };
}
