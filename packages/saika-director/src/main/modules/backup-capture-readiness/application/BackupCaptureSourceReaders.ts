// SPDX-License-Identifier: Apache-2.0
/** The capture plans and their events, from which the selectable backup sources are listed. */
export interface BackupCaptureSourceReaders {
  readonly plans: { list(): readonly { readonly eventId: string; readonly sourceLabel: string }[] };
  readonly events: { findById(eventId: string): { readonly name: string } | null };
}
