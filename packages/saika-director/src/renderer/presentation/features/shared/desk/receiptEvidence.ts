// SPDX-License-Identifier: Apache-2.0
import { resolveSourceTime } from '@sasakiuri/saika-protocol/v3/source-time';
import type { DeskReceipt } from '@/shared/ipc/contracts/receiptDesk.contract';

export function displayTime(instant?: string | null, source?: DeskReceipt['received']['occurredSource']) {
  return instant && source
    ? instant + ' · ' + source.localTime + source.offset + ' (' + source.timeZone + ')'
    : instant;
}

export function readEvidenceRefs(text: string) {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => {
      const [kind, digest, ...extra] = line.trim().split(/\s+/);
      if (extra.length) throw new Error('Enter one evidence kind and digest per line.');
      return { kind, digest };
    });
}

export function readSourceTime(data: FormData, name: string) {
  const localTime = String(data.get(name) ?? '').trim();
  if (!localTime) return undefined;
  return resolveSourceTime(
    localTime + String(data.get(name + 'Offset') ?? ''),
    String(data.get('sourceZone') ?? '').trim(),
  );
}

export function readTimeEvidence(data: FormData, key: string, now: string, required = false) {
  const field = (name: string) => String(data.get(name) ?? '').trim();
  const occurred = field(key);
  const recorded = field(key + 'RecordedAt');
  const basis = field(key + 'Basis') || 'UNKNOWN';
  const uncertaintyMs = field(key + 'Uncertainty') || null;
  const evidenceRefs = readEvidenceRefs(field(key + 'Evidence'));
  if (!required && !occurred && !recorded && basis === 'UNKNOWN' && uncertaintyMs === null && !evidenceRefs.length)
    return null;
  const occurrence = readSourceTime(data, key);
  const recording = readSourceTime(data, key + 'RecordedAt');
  return {
    occurredAt: occurrence?.instant ?? null,
    recordedAt: recording?.instant ?? now,
    ...(occurrence && { occurredSource: occurrence.source }),
    ...(recording && { recordedSource: recording.source }),
    basis,
    uncertaintyMs,
    evidenceRefs,
  };
}
