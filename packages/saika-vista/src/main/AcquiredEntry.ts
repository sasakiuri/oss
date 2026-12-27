// SPDX-License-Identifier: Apache-2.0
import { VistaSnapshotSchema, type VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

import type { SnapshotEntry } from '../shared/model';

import type { Document } from './document';

/** A private copy parsed at receipt. Only the acquisition path constructs these for the write queue. */
export class AcquiredEntry implements SnapshotEntry {
  readonly snapshot: VistaSnapshot;
  readonly state: SnapshotEntry['state'];
  readonly receivedAt: number;
  readonly error: string | null;

  constructor(raw: unknown, source: Document['sources'][number], subjectId: string) {
    const snapshot = VistaSnapshotSchema.parse(raw);
    if (snapshot.sourceId !== source.id || snapshot.subjectId !== subjectId)
      throw new Error('Snapshot subject does not match the selection');
    if (source.catalog.identity.kind === 'lane' && snapshot.ranking)
      throw new Error('A Lane source must not provide rankings');
    const hasParticipants = snapshot.participants.length > 0;
    // Published competition results are reconfirmed by Director independently
    // of the completeness or availability of each Lane's target history.
    const confirmedPublication =
      source.catalog.identity.kind === 'director' && snapshot.ranking?.kind === 'competition';
    const stale =
      !confirmedPublication &&
      hasParticipants &&
      snapshot.participants.every((participant) => participant.dataState === 'stale');
    const incomplete =
      !confirmedPublication &&
      hasParticipants &&
      snapshot.participants.every((participant) => participant.dataState === 'stale' || !participant.historyComplete);

    this.snapshot = snapshot;
    this.state = stale ? 'stale' : incomplete ? 'syncing' : 'live';
    this.receivedAt = Date.now();
    this.error = stale
      ? 'The source cannot confirm current Lane data'
      : incomplete
        ? 'The source has not confirmed complete shooting history'
        : null;
  }
}
