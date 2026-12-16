// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from 'react';

import { useBusyAction } from '@/renderer/presentation/hooks/useBusyAction';
import { readBoundedUtf8File } from '@/renderer/presentation/utils/readBoundedUtf8File';
import { timedTargetService } from '@/renderer/services/timedTargetService';
import {
  MAX_TIMING_MEASUREMENT_BYTES,
  type TimingMeasurementAnalysis,
  type TimingMeasurementRequest,
} from '@/shared/ipc/contracts/timingMeasurements.schema';

export interface AnalyzedTimingMeasurements {
  request: TimingMeasurementRequest;
  analysis: TimingMeasurementAnalysis;
}

/**
 * The measurement data form and its analysis. Any change of the input, an import or a new analysis first discards
 * the previous analysis (`onAnalyzed(null)`); an analysis that answers after unmount is ignored.
 */
export function useTimingMeasurementImport(onAnalyzed: (value: AnalyzedTimingMeasurements | null) => void) {
  const [sourceName, setSourceName] = useState('');
  const [content, setContent] = useState('');
  const [receiptMargin, setReceiptMargin] = useState('');
  const [clockMargin, setClockMargin] = useState('');
  const [analysis, setAnalysis] = useState<TimingMeasurementAnalysis | null>(null);
  const { busy, error, setError, run } = useBusyAction();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const invalidate = () => {
    setAnalysis(null);
    setError(null);
    onAnalyzed(null);
  };
  const act = (work: () => Promise<void>) => {
    invalidate();
    return run(work);
  };

  /** Reads a measurement file into the source name and samples. */
  const importFile = (file: File) =>
    act(async () => {
      const text = await readBoundedUtf8File(
        file,
        MAX_TIMING_MEASUREMENT_BYTES,
        'Measurement files must not exceed 256 KiB',
      );
      setSourceName(file.name);
      setContent(text);
    });

  const analyze = () =>
    act(async () => {
      const request = {
        sourceName,
        content,
        receiptMarginMilliseconds: Number(receiptMargin),
        clockMarginMilliseconds: Number(clockMargin),
      };
      const value = await timedTargetService.analyzeMeasurements(request);
      if (!mounted.current) return;
      setAnalysis(value);
      onAnalyzed({ request, analysis: value });
    });

  return {
    sourceName,
    setSourceName,
    content,
    setContent,
    receiptMargin,
    setReceiptMargin,
    clockMargin,
    setClockMargin,
    analysis,
    busy,
    error,
    invalidate,
    importFile,
    analyze,
  };
}
