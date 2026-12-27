// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useRef, useState } from 'react';

import type { AudienceState, ScreenConfig, SnapshotEntry } from '../shared/model';

import { useBridgeRefresh } from './useBridgeRefresh';

interface ClockCorrection {
  readonly at: number;
  readonly receipts: ReadonlySet<string>;
}

// IPC can clone a cached receipt. A newer revision may also reuse the same wall time after a correction.
function receiptKey({ snapshot, receivedAt }: SnapshotEntry): string {
  const { sourceId, subjectId, generation, revision, capturedAt } = snapshot;
  return JSON.stringify([sourceId, subjectId, generation, revision, capturedAt, receivedAt]);
}

function afterCorrection(state: AudienceState | null, correction: ClockCorrection | null): AudienceState | null {
  if (!state || !correction) return state;
  return {
    ...state,
    entries: state.entries.map((entry) =>
      entry.state === 'live' && (entry.receivedAt <= correction.at || correction.receipts.has(receiptKey(entry)))
        ? { ...entry, state: 'syncing' }
        : entry,
    ),
  };
}

function pauseLiveEntries(state: AudienceState | null): AudienceState | null {
  if (!state) return null;
  return {
    ...state,
    entries: state.entries.map((entry) => (entry.state === 'live' ? { ...entry, state: 'stale' } : entry)),
  };
}

/** Report the current revision only after the window has had a chance to paint it. */
function useRenderReports(config: ScreenConfig | undefined) {
  const revision = config?.revision;
  useEffect(() => {
    if (revision === undefined) return;
    let frame: number;
    let timer: number | undefined;
    const requestReport = () => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          void window.vista.rendered(revision).catch(() => undefined);
          timer = window.setTimeout(requestReport, 750);
        });
      });
    };
    requestReport();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [config?.id, revision]);
}

/** Keep refresh, wall-clock confirmation and render reports independent of the selected screen layout. */
export function useAudienceDisplay() {
  const [state, setState] = useState<AudienceState | null>(null);
  const [now, setNow] = useState(Date.now);
  const [epoch, setEpoch] = useState(Date.now);
  const latestEntries = useRef<SnapshotEntry[]>([]);
  const [correction, setCorrection] = useState<ClockCorrection | null>(null);

  useBridgeRefresh(
    () => window.vista.getAudience(),
    2000,
    (next) => {
      latestEntries.current = next.entries;
      setNow(Date.now());
      setState(next);
    },
    (_cause, latest) => {
      if (latest) setState(pauseLiveEntries);
    },
  );

  useEffect(() => {
    let previousWall = Date.now();
    let previousMonotonic = performance.now();
    const tick = window.setInterval(() => {
      const wall = Date.now();
      const monotonic = performance.now();
      if (Math.abs(wall - previousWall - (monotonic - previousMonotonic)) > 1000) {
        setCorrection({ at: wall, receipts: new Set(latestEntries.current.map(receiptKey)) });
      }
      previousWall = wall;
      previousMonotonic = monotonic;
      setNow(wall);
    }, 250);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => setEpoch(Date.now()), [state?.config.id, state?.config.revision]);
  useRenderReports(state?.config);
  // The 250 ms clock tick never changes which receipts preceded a wall-clock correction.
  const display = useMemo(() => afterCorrection(state, correction), [state, correction]);
  return display && { state: display, now, elapsed: Math.max(0, now - epoch) };
}
