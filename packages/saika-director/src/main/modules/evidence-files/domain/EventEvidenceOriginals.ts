// SPDX-License-Identifier: Apache-2.0

/** An original filed in a target-examination case, whose custody record names that case's evidence and hash. */
export interface EventEvidenceOriginal {
  readonly fileId: string;
  readonly caseId: string;
  readonly fileName: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

/** The originals filed in the target-examination cases linked to an event. */
export interface IEventEvidenceOriginals {
  /** The event's originals, ordered by file name and ID. */
  list(eventId: string): EventEvidenceOriginal[];
  find(eventId: string, fileId: string): EventEvidenceOriginal | undefined;
  /** An original of the case with this content digest. */
  findInCase(caseId: string, sha256: string): EventEvidenceOriginal | undefined;
  /** The stored bytes, or null when none are stored; throws when they differ from the custody record. */
  content(original: EventEvidenceOriginal): Buffer | null;
}
