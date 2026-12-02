// SPDX-License-Identifier: MIT
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { readArchivedIssuedDecision } from './archive-issued-decision.mjs';
import { BlobStore } from './blob-store.mjs';
import { citedAtFreeze } from './case-entries.mjs';
import { resolveIssuedProcedure } from './rule-manifest.mjs';
import { validateRecord } from './wire.mjs';

const mediaType = 'application/vnd.saika.filed-result-reading+json';

export function compareFiledReadings(authority, readings) {
  const designated = readings.filter((reading) => reading.method === authority);
  const measure = (reading) => reading.profileDigest + '/' + reading.unit;
  let state;
  if (!designated.length) state = 'DESIGNATED_READING_MISSING';
  else if (new Set(designated.map((reading) => measure(reading) + '/' + reading.value)).size > 1)
    state = 'DESIGNATED_REPORTS_DIFFER';
  else if (designated.length === readings.length) state = 'NO_COMPARISON_SOURCE';
  else if (readings.some((reading) => measure(reading) !== measure(designated[0]))) state = 'MEASURES_DIFFER';
  else
    state = readings.every((reading) => reading.value === designated[0].value)
      ? 'REPORTED_VALUES_AGREE'
      : 'REPORTED_VALUES_DIFFER';
  return { state, designated, readings };
}

export function readFiledReadingComparison(db, identity, { decisionId, entryId, sourceDigest }) {
  const { workspaceId, meetId } = identity;
  const { decision, current } = readArchivedIssuedDecision(db, identity, decisionId);
  const { proposal } = decision;
  const { manifest } = resolveIssuedProcedure(db, workspaceId, meetId, decision);
  const row = db
    .prepare('SELECT owner,record FROM case_receipts WHERE workspace=? AND meet_id=? AND case_id=?')
    .get(workspaceId, meetId, proposal.caseId);
  if (!row) throw new Error('Historical case receipt unavailable');
  const original = JSON.parse(row.record);
  const blobs = new BlobStore(db, { readOnly: true });
  function requireSource(digest, type) {
    if (!citedAtFreeze(db, workspaceId, original, proposal, digest))
      throw new Error('Document absent from frozen case evidence');
    return blobs.content(workspaceId, row.owner, digest, proposal.scope, type);
  }
  requireSource(sourceDigest);
  const typed = db.prepare(
    "SELECT 1 FROM blob_uploads WHERE workspace=? AND owner=? AND expected_digest=? AND media_type=? AND state='VERIFIED' LIMIT 1",
  );
  const refs = new Set(
    proposal.effects
      .filter((effect) => effect.kind === 'MANUAL_OUTCOME_ONLY')
      .flatMap((effect) => effect.payload.evidenceRefs)
      .filter((ref) => ref.kind === 'DOCUMENT')
      .map((ref) => ref.digest),
  );
  const readings = [];
  for (const digest of refs) {
    if (!typed.get(workspaceId, row.owner, digest, mediaType)) continue;
    const file = requireSource(digest, mediaType);
    if (file.size > 256 * 1024) throw new Error('Reading paper exceeds the wire record size limit');
    const reading = validateRecord('FiledResultReading', parseWireJson(Buffer.concat([...file.chunks])));
    if (reading.entryId !== entryId || reading.sourceDigest !== sourceDigest) continue;
    requireSource(reading.profileDigest);
    readings.push({ ...reading, documentDigest: digest });
  }
  return {
    decisionId,
    decisionRevision: decision.decisionRevision,
    current,
    entryId,
    sourceDigest,
    manifestId: manifest.manifestId,
    manifestRevision: manifest.revision,
    authority: manifest.scoreAuthority,
    ...compareFiledReadings(manifest.scoreAuthority, readings),
  };
}
