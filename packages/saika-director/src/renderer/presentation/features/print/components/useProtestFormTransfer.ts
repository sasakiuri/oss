import { useState } from 'react';

import { createProtestFormTransfer } from '@/renderer/infrastructure/forms/ProtestFormTransfer';
import { errorMessage } from '@/renderer/services/serviceError';
import type { ProtestCaseDto } from '@/shared/ipc/contracts';

/**
 * Owns the temporary entries of a protest or appeal form transfer and the clipboard copy. `prepare` builds the form
 * values from the record and the entries; values that cannot be prepared become the error instead.
 */
export function useProtestFormTransfer(protest: ProtestCaseDto, parent: ProtestCaseDto | null) {
  const [timeZone, setTimeZone] = useState('UTC');
  const [eventName, setEventName] = useState('');
  const [juryName, setJuryName] = useState('');
  const [nation, setNation] = useState('');
  const [receivingOfficial, setReceivingOfficial] = useState('');
  const [copyError, setCopyError] = useState<string | null>(null);
  const prepare = () => {
    let transfer;
    let error: string | null = null;
    try {
      transfer = createProtestFormTransfer(protest, {
        timeZone,
        parent,
        eventName,
        juryName,
        nation,
        receivingOfficial,
      });
    } catch (caught) {
      error = errorMessage(caught, 'Unable to prepare form values');
    }
    return { transfer, error };
  };
  const copy = async (value: string) => {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setCopyError('Clipboard unavailable. Select and copy the displayed value manually.');
    }
  };
  return {
    timeZone,
    setTimeZone,
    eventName,
    setEventName,
    juryName,
    setJuryName,
    nation,
    setNation,
    receivingOfficial,
    setReceivingOfficial,
    copyError,
    prepare,
    copy,
  };
}
