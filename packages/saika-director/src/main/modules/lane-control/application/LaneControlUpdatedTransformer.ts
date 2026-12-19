import type { EventTransformer, SendRendererEvent } from '@/main/shared-infra/ipc/EventForwardingRule';
import type { LaneState } from '@/shared/ipc/contracts';

import type { LaneControlUpdated } from '../domain/events';

import { DiffCalculator } from './DiffCalculator';

const MAX_SEQ = 0xffffffff;

export function nextLanePatchSequence(previous: number): number {
  return (previous + 1) % MAX_SEQ;
}

/** Sends a Lane's full state once, then only the changed fields with a per-Lane sequence number. */
export class LaneControlUpdatedTransformer implements EventTransformer<'LaneControlUpdated'> {
  private diffCalculator = new DiffCalculator<LaneState>();
  private seqMap = new Map<string, number>();

  forward(e: LaneControlUpdated, send: SendRendererEvent): void {
    const { type: _type, timestamp: _timestamp, laneId: _laneId, ...current } = e;
    const { isInitial, patch } = this.diffCalculator.calculateDiff(e.laneId, current);

    if (isInitial) {
      send('laneControlUpdated', {
        laneId: e.laneId,
        ...current,
      });
    } else if (Object.keys(patch).length > 0) {
      const seq = this.getNextSequenceNumber(e.laneId);
      send('laneControlPatched', {
        laneId: e.laneId,
        seq,
        patch,
      });
    }
  }

  cleanup(): void {
    this.diffCalculator.clearAll();
    this.seqMap.clear();
  }

  private getNextSequenceNumber(laneId: string): number {
    const seq = nextLanePatchSequence(this.seqMap.get(laneId) ?? 0);
    this.seqMap.set(laneId, seq);
    return seq;
  }
}
