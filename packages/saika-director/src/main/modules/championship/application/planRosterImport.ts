// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

import type { RosterImportInput, RosterReviewRow } from '@/shared/ipc/contracts';

import { EventId } from '../domain/EventId';
import type { Participant } from '../domain/Participant';
import { parseRosterCsv } from './parseRosterCsv';
import { participantFromRow } from './planParticipantSave';

const values = (p: Participant): Record<string, string | null> => ({
  playerName: p.playerName,
  familyName: p.familyName,
  affiliation: p.affiliation,
  ...p.officialEntry,
});

function changes(before: Participant | undefined, after: Participant): RosterReviewRow['changes'] {
  const original = before && values(before);
  return Object.entries(values(after)).flatMap(([field, value]) => {
    const previous = original?.[field] ?? null;
    return previous === value ? [] : [{ field, before: previous, after: value }];
  });
}

/** A registration file's CSV text and, for an uploaded file, its exact bytes and the encoding that read them. */
export function rosterSource(input: RosterImportInput) {
  if (!('source' in input)) return { csv: input.csv, file: null };
  const bytes = Buffer.from(input.source.base64, 'base64');
  if (bytes.toString('base64') !== input.source.base64) throw new Error('Invalid roster file content');
  let encoding: string = input.source.encoding;
  if (encoding === 'auto') {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    else encoding = 'utf-8';
  }
  try {
    const csv = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    return { csv, file: { bytes, encoding, sha256: createHash('sha256').update(bytes).digest('hex') } };
  } catch {
    throw new Error('Could not decode this CSV. Select the encoding used by the source file.');
  }
}

/** A participant's link to the external registration row it was added or linked from. */
export interface RosterBinding {
  readonly id: string;
  readonly roster_row_id: string;
}

/**
 * Matches each CSV row to the participant its external row or participant ID names, and plans the participants to
 * add, link or update. Rows that may be a participant already on the list name their candidates for review.
 */
export function planRosterImport(
  eventId: string,
  csv: string,
  existing: readonly Participant[],
  bindings: readonly RosterBinding[],
) {
  const event = EventId.create(eventId);
  const byId = new Map(existing.map((p) => [p.id.value, p]));
  const byKey = new Map(bindings.map((v) => [v.roster_row_id, v.id]));
  const keyById = new Map(bindings.map((v) => [v.id, v.roster_row_id]));
  const byIdentity = new Map<string, Participant[]>();
  for (const p of existing) {
    for (const key of identityHints(p)) {
      const candidates = byIdentity.get(key) ?? [];
      candidates.push(p);
      byIdentity.set(key, candidates);
    }
  }
  const targeted = new Set<string>();
  const planned: { row: RosterReviewRow; participant: Participant }[] = [];
  let nextOrder = existing.reduce((max, p) => Math.max(max, p.sortOrder + 1), 0);
  const rows = parseRosterCsv(csv).map((entry): RosterReviewRow => {
    const matched = byKey.get(entry.externalRowId);
    if (matched && entry.participantId && matched !== entry.participantId)
      throw new Error(`External row ${entry.externalRowId} is already linked to another participant`);
    const id = matched ?? entry.participantId;
    const before = id ? byId.get(id) : undefined;
    if (id) {
      if (!before) throw new Error(`Participant ${id} does not belong to this event`);
      if (!matched && keyById.has(id)) throw new Error(`Participant ${id} is already linked to another external row`);
      if (targeted.has(id)) throw new Error(`Multiple CSV rows refer to participant ${id}`);
      targeted.add(id);
    }
    const participant = participantFromRow(
      { ...entry, affiliation: entry.affiliation ?? before?.affiliation ?? '' },
      before?.sortOrder ?? nextOrder++,
      event,
      before,
    );
    const diff = changes(before, participant);
    const checkIdentity = !before || diff.some((c) => ['playerName', 'issfId', 'startNumber'].includes(c.field));
    const candidates = checkIdentity
      ? [...new Set(identityHints(participant).flatMap((key) => byIdentity.get(key) ?? []))].filter(
          (p) => p.id.value !== id,
        )
      : [];
    const row: RosterReviewRow = {
      externalRowId: entry.externalRowId,
      participantId: id ?? null,
      playerName: participant.playerName,
      action: !before ? 'ADD' : !matched ? 'LINK' : diff.length ? 'UPDATE' : 'UNCHANGED',
      changes: diff,
      candidates: candidates.map((p) => ({
        id: p.id.value,
        playerName: p.playerName,
        affiliation: p.affiliation,
        externalRowId: keyById.get(p.id.value) ?? null,
      })),
    };
    if (row.action !== 'UNCHANGED') planned.push({ row, participant });
    return row;
  });
  return { rows, planned };
}

/** Binds a preview to the event's import ledger position, its rows and the exact file it was read from. */
export function rosterReviewDigest(
  eventId: string,
  lastSequence: number | null,
  rows: readonly RosterReviewRow[],
  file: { readonly sha256: string; readonly encoding: string } | null,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify(file ? [eventId, lastSequence, rows, file.sha256, file.encoding] : [eventId, lastSequence, rows]),
    )
    .digest('hex');
}

function identityHints(p: Participant): string[] {
  const keys = ['name:' + p.playerName.normalize('NFC').toLowerCase()];
  if (p.officialEntry.issfId) keys.push('issf:' + p.officialEntry.issfId.toLowerCase());
  if (p.officialEntry.startNumber) keys.push('number:' + p.officialEntry.startNumber);
  return keys;
}
