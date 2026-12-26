// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readRulingPapers } from './archive-ruling-papers.mjs';
import { resolveIssuedProcedure } from './rule-manifest.mjs';

const mediaType = 'application/vnd.saika.filed-result-reading+json';

export function compareFiledReadings(authority, readings, calculationBundleDigest) {
  const designated = readings.filter((reading) => reading.method === authority);
  const measure = (reading) => reading.profileDigest + '/' + reading.unit;
  let state;
  if (!designated.length) state = 'DESIGNATED_READING_MISSING';
  else if (authority === 'NATIVE_VERIFIED' && designated.some((r) => r.profileDigest !== calculationBundleDigest))
    state = 'DESIGNATED_PROFILE_MISMATCH';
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
  const { decision, current, requireSource, papers } = readRulingPapers(
    db,
    identity,
    decisionId,
    mediaType,
    'FiledResultReading',
  );
  const { manifest } = resolveIssuedProcedure(db, identity.workspaceId, identity.meetId, decision);
  requireSource(sourceDigest);
  const readings = papers.filter((paper) => paper.entryId === entryId && paper.sourceDigest === sourceDigest);
  for (const reading of readings) requireSource(reading.profileDigest);
  return {
    decisionId,
    decisionRevision: decision.decisionRevision,
    current,
    entryId,
    sourceDigest,
    manifestId: manifest.manifestId,
    manifestRevision: manifest.revision,
    authority: manifest.scoreAuthority,
    ...(manifest.scoreAuthority === 'NATIVE_VERIFIED' && { calculationBundleDigest: manifest.calculationBundleDigest }),
    ...compareFiledReadings(manifest.scoreAuthority, readings, manifest.calculationBundleDigest),
  };
}
