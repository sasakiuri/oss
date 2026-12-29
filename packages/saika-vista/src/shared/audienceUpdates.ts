// SPDX-License-Identifier: Apache-2.0
import { VistaSnapshotSchema, type VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';
import { z } from 'zod';

import { AudienceStateSchema, SnapshotEntrySchema, sameSubject, type AudienceState } from './model';

const { sourceId, subjectId, generation, revision, capturedAt } = VistaSnapshotSchema.shape;
const VersionSchema = z.object({ sourceId, subjectId, generation, revision });
export const AudienceVersionsSchema = z.array(VersionSchema);
type Version = z.infer<typeof VersionSchema>;

// DisplayState rejects a change to any field except capturedAt within one revision.
// Every refresh still carries the full selection, receipt state and display timing.
const ReceiptSchema = SnapshotEntrySchema.omit({ snapshot: true })
  .extend({
    unchanged: VersionSchema.extend({ capturedAt }),
  })
  .strict();
export const AudienceUpdateSchema = AudienceStateSchema.extend({
  entries: z.array(z.union([ReceiptSchema, SnapshotEntrySchema])),
});
type AudienceUpdate = z.infer<typeof AudienceUpdateSchema>;

export function versionOf(snapshot: VistaSnapshot): Version {
  const { sourceId, subjectId, generation, revision } = snapshot;
  return { sourceId, subjectId, generation, revision };
}

function sameVersion(a: Version, b: Version): boolean {
  return sameSubject(a, b) && a.generation === b.generation && a.revision === b.revision;
}

/** Use a full entry whenever a subject moves, is added, or receives a new revision. */
export function audienceUpdate(state: AudienceState, versions: readonly Version[]): AudienceUpdate {
  return {
    ...state,
    entries: state.entries.map((entry, index) => {
      const known = versions[index];
      if (!known || !sameVersion(known, entry.snapshot)) return entry;
      const { snapshot, ...receipt } = entry;
      return { ...receipt, unchanged: { ...versionOf(snapshot), capturedAt: snapshot.capturedAt } };
    }),
  };
}

/** Reuse only snapshots from the validated response that this particular request described. */
export function applyAudienceUpdate(previous: AudienceState, update: AudienceUpdate): AudienceState {
  return {
    ...update,
    entries: update.entries.map((entry, index) => {
      if ('snapshot' in entry) return entry;
      const known = previous.entries[index]?.snapshot;
      if (!known || !sameVersion(known, entry.unchanged)) throw new Error('Unrecognized audience snapshot revision');
      const { unchanged, ...receipt } = entry;
      return { ...receipt, snapshot: { ...known, capturedAt: unchanged.capturedAt } };
    }),
  };
}
