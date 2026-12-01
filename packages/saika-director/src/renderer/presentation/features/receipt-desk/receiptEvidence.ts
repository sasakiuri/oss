// SPDX-License-Identifier: MIT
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

export function readTimeEvidence(data: FormData, key: string, now: string, required = false) {
  const field = (name: string) => String(data.get(name) ?? '').trim();
  const occurred = field(key);
  const recorded = field(key + 'RecordedAt');
  const basis = field(key + 'Basis') || 'UNKNOWN';
  const uncertaintyMs = field(key + 'Uncertainty') || null;
  const evidenceRefs = readEvidenceRefs(field(key + 'Evidence'));
  if (!required && !occurred && !recorded && basis === 'UNKNOWN' && uncertaintyMs === null && !evidenceRefs.length)
    return null;
  return {
    occurredAt: occurred ? new Date(occurred).toISOString() : null,
    recordedAt: recorded ? new Date(recorded).toISOString() : now,
    basis,
    uncertaintyMs,
    evidenceRefs,
  };
}
