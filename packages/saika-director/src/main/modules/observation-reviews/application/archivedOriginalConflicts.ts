// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { originalReceiptFingerprint, type CompetitionShotObservation } from '@/main/modules/mqtt';
import type { ReviewSubject } from './ObservationReviewService';

export interface ArchivedOriginalConflict {
  subject: ReviewSubject;
  sessionIds: ReadonlySet<string>;
  shotIds: ReadonlySet<string>;
}

/** Compare the original contents of repeated identifiers in the stored receipt journal. */
export function archivedOriginalConflicts(receipts: readonly CompetitionShotObservation[]): ArchivedOriginalConflict[] {
  function groupByIdentity(field: 'shotId' | 'sourceObservationId') {
    const byId = new Map<string, CompetitionShotObservation[]>();
    for (const receipt of receipts) {
      if (receipt[field] === null) continue;
      const key = JSON.stringify([receipt.competitionId, receipt.laneId, receipt[field]]);
      const group = byId.get(key);
      if (group) group.push(receipt);
      else byId.set(key, [receipt]);
    }
    return byId.values();
  }
  const conflicts: ArchivedOriginalConflict[] = [];
  function compare(group: CompetitionShotObservation[], key: string) {
    if (group.length < 2 || group.every((row) => row.payloadJson === group[0]!.payloadJson)) return;
    const variants = new Map<string, CompetitionShotObservation>();
    for (const r of group) {
      const fingerprint = originalReceiptFingerprint(r.payloadJson);
      if (!variants.has(fingerprint)) variants.set(fingerprint, r);
    }
    if (variants.size < 2) return;
    const first = group[0]!;
    const id = `conflict:${first.laneId}:${key}`;
    const revision = createHash('sha256')
      .update([...variants.keys()].sort().join('\n'))
      .digest('hex');
    conflicts.push({
      subject: {
        id,
        kind: 'CONFLICTING_ORIGINAL',
        competitionId: first.competitionId,
        laneId: first.laneId,
        occurredAt: first.observedAt.toISOString(),
        detail: `Incompatible originals in archived receipts: ${[...variants.values()].map((r) => r.id).join(', ')}`,
        evidenceReference: id,
        revision,
      },
      sessionIds: new Set(group.map((r) => r.sessionId)),
      shotIds: new Set(group.map((r) => r.shotId)),
    });
  }
  for (const group of groupByIdentity('shotId')) compare(group, `shot:${group[0]!.shotId}`);
  for (const group of groupByIdentity('sourceObservationId')) {
    if (group.some((r) => r.shotId !== group[0]!.shotId))
      compare(group, `observation:${group[0]!.sourceObservationId}`);
  }
  return conflicts;
}
