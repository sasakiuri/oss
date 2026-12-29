// SPDX-License-Identifier: Apache-2.0
import type { VistaCatalog, VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

import { errorMessage } from '@/shared/errors/errorMessage';

export const unreadableArchive = 'A saved Vista archive is unreadable; the file has been retained for recovery.';

type Subject = VistaCatalog['subjects'][number];

function unavailableSubject(
  id: string,
  snapshot: VistaSnapshot | null | undefined,
  fallbackLabel: string,
  reason: string,
): Subject {
  return {
    id,
    label: snapshot?.label ?? fallbackLabel,
    eventCode: snapshot?.definition.eventCode ?? 'Unsupported',
    competition: snapshot?.definition.name ?? null,
    relay: null,
    availability: 'unsupported',
    reason,
  };
}

/**
 * Archives and catalog entries use subject IDs. Failures use competition IDs
 * so a new run can replace a failed one without hiding an older saved subject.
 */
export class LaneVistaCatalog {
  private readonly unsupported = new Map<string, Subject>();
  private readonly captureErrors = new Map<string, Subject>();
  private readonly rejectedArchives = new Map<string, Subject>();

  constructor(unavailable: ReadonlyMap<string, VistaSnapshot | null>) {
    for (const [id, snapshot] of unavailable) {
      const reason = snapshot
        ? 'A saved archive for this competition is unreadable; its data cannot be confirmed.'
        : unreadableArchive;
      this.rejectedArchives.set(id, unavailableSubject(id, snapshot, 'Saved Vista archive unavailable', reason));
    }
    for (const [id, subject] of this.rejectedArchives) this.unsupported.set(id, subject);
  }

  get captureError(): string | null {
    return this.captureErrors.values().next().value?.reason ?? null;
  }

  beginFullRefresh(competitionIds: ReadonlySet<string>): void {
    this.unsupported.clear();
    for (const [id, subject] of this.rejectedArchives) this.unsupported.set(id, subject);
    for (const subject of this.captureErrors.values()) this.unsupported.set(subject.id, subject);
    for (const id of this.captureErrors.keys()) {
      if (!competitionIds.has(id)) this.clearCaptureError(id);
    }
  }

  assertAvailable(id: string): void {
    const subject = this.unsupported.get(id);
    if (subject) throw new Error(subject.reason ?? 'Unsupported competition');
  }

  list(snapshots: Iterable<VistaSnapshot>, active: VistaSnapshot | undefined): Subject[] {
    const subjects: Subject[] = [];
    for (const snapshot of snapshots) {
      if (this.unsupported.has(snapshot.subjectId)) continue;
      const current =
        snapshot === active && snapshot.participants.some((participant) => participant.dataState === 'live');
      const subject: Subject = {
        id: snapshot.subjectId,
        label: current ? `Current · ${snapshot.label}` : snapshot.label,
        eventCode: snapshot.definition.eventCode,
        competition: snapshot.definition.name,
        relay: null,
        availability: 'available',
        reason: null,
      };
      if (current) subjects.unshift(subject);
      else subjects.push(subject);
    }
    return [...subjects, ...this.unsupported.values()];
  }

  showTraining(sessionId: string, laneName: string, eventCode: string): void {
    const id = `session:${sessionId}`;
    this.unsupported.set(id, {
      id,
      label: `${laneName} · Training`,
      eventCode,
      competition: null,
      relay: null,
      availability: 'unsupported',
      reason: 'Start a supported standard competition in Lane to publish its selected rule definition.',
    });
  }

  unsupportedDefinition(subjectId: string, laneName: string, competitionName: string): void {
    this.unsupported.set(subjectId, {
      id: subjectId,
      label: `${laneName} · ${competitionName}`,
      eventCode: 'Unsupported',
      competition: competitionName,
      relay: null,
      availability: 'unsupported',
      reason: 'The stored rule definition is outside the supported standard individual events.',
    });
  }

  allow(subjectId: string): void {
    this.unsupported.delete(subjectId);
  }

  rejectCapture(competitionId: string, snapshot: VistaSnapshot | undefined, cause: unknown): void {
    const id = snapshot?.subjectId ?? competitionId;
    const detail = errorMessage(cause, 'Stored data could not be read');
    const reason = `Vista data for ${id} cannot be confirmed: ${detail}`.slice(0, 2048);
    const subject = unavailableSubject(id, snapshot, `Vista subject ${id}`, reason);
    this.captureErrors.set(competitionId, subject);
    this.unsupported.set(id, subject);
  }

  clearCaptureError(competitionId: string): void {
    const previous = this.captureErrors.get(competitionId);
    // A newer notice can already occupy the same subject ID.
    if (previous && this.unsupported.get(previous.id) === previous) this.unsupported.delete(previous.id);
    this.captureErrors.delete(competitionId);
  }
}
