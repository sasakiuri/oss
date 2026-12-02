// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { authorityPayloadDigest } from './procedure-validation.mjs';
import { candidateChunks, rendererFor } from './result-candidates.mjs';
import { validateRecord } from './wire.mjs';

const columns = [
  '順位',
  'エントリー ID',
  '合計',
  'インナーテン',
  'シリーズ順の得点（0.1 点単位）',
  '会場提出 ID',
  '成績版 ID',
  '原資料の SHA-256',
];
const tableStart =
  '<table><thead><tr>' + columns.map((title) => '<th>' + title + '</th>').join('') + '</tr></thead><tbody>';
const tableEnd = '</tbody></table></html>';

function* lines(parts) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for (const part of parts) {
    if (part === null) continue;
    const text = typeof part === 'string' ? part : decoder.decode(part, { stream: true });
    const segments = (pending + text).split('\n');
    pending = segments.pop();
    yield* segments;
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

// In this report format the published ranks exist only in the sealed HTML. Read its fixed
// table as data. A different layout requires its own reader before any ranks can be compared.
function standings(parts) {
  const entries = new Map();
  let state = 'HEADER';
  for (const line of lines(parts)) {
    if (state === 'HEADER') {
      if (line === tableStart) state = 'ROWS';
      continue;
    }
    if (state === 'ROWS' && line === tableEnd) {
      state = 'END';
      continue;
    }
    if (state !== 'ROWS' || !line.startsWith('<tr><td>') || !line.endsWith('</td></tr>'))
      throw new Error('Unsupported archived qualification table');
    const cells = line.slice('<tr><td>'.length, -'</td></tr>'.length).split('</td><td>');
    if (cells.length !== columns.length) throw new Error('Unsupported archived qualification row');
    const [place, entry, , , , submission, version, source] = cells;
    const rank = place === '—' ? null : Number(place);
    if (rank !== null && (!Number.isSafeInteger(rank) || rank < 1 || String(rank) !== place))
      throw new Error('Invalid archived qualification rank');
    const row = {
      entryId: validateRecord('Id', entry),
      submissionId: validateRecord('Id', submission),
      resultRevisionId: validateRecord('Id', version),
      sourceDigest: validateRecord('Digest', source),
      rank,
    };
    const key = row.submissionId + '/' + row.entryId;
    if (entries.has(key)) throw new Error('Duplicate entry in qualification table');
    entries.set(key, row);
  }
  if (state !== 'END') throw new Error('Missing or unsupported archived qualification table');
  return entries;
}

export function compareArchivedRules(db, reservation, cut, artifact, policyBytes) {
  const policy = validateRecord('QualificationRankingPolicy', parseWireJson(policyBytes));
  if (
    policy.scopeId !== reservation.scope ||
    policy.tieBreaks.includes('REVERSE_SERIES_X10') !== (policy.seriesCount !== null)
  )
    throw new Error('Comparison policy scope or series count differs from the qualification contract');
  const policyDigest = 'sha256:' + createHash('sha256').update(policyBytes).digest('hex');
  const trial = { ...cut, qualification: { policy, digest: policyDigest } };
  const reader = rendererFor(trial);
  const basis = {
    publicationId: reservation.publication,
    edition: reservation.edition,
    scopeId: reservation.scope,
    sourceCutDigest: cut.cutDigest,
    issuedDocumentDigest: artifact.digest,
    issuedRendererDigest: artifact.rendererDigest,
    issuedPolicyDigest: cut.qualification.digest,
    comparisonRendererDigest: reader.digest,
    comparisonPolicyDigest: policyDigest,
  };
  const issued = standings(candidateChunks(db, reservation.job));
  const comparison = {
    purpose: 'COMPARISON_ONLY',
    comparisonInputDigest: authorityPayloadDigest(basis),
    ...basis,
    comparisonRuleRef: policy.ruleRef,
    entryCount: issued.size,
  };
  let proposed;
  try {
    proposed = standings(reader.document(db, reservation, trial));
  } catch (error) {
    if (
      ![
        'QUALIFICATION_TIE_DECISION_REQUIRED',
        'QUALIFICATION_INNER_TENS_REQUIRED',
        'QUALIFICATION_SERIES_REQUIRED',
      ].includes(error.code)
    )
      throw error;
    return { ...comparison, state: 'UNRESOLVED', reason: error.code, detail: error.message };
  }
  if (issued.size !== proposed.size) throw new Error('Comparison entries differ from the issued edition');
  const changes = [];
  for (const [key, row] of issued) {
    const next = proposed.get(key);
    if (!next || next.resultRevisionId !== row.resultRevisionId || next.sourceDigest !== row.sourceDigest)
      throw new Error('Comparison refers to a different filed result');
    if (row.rank !== next.rank) {
      const { rank: issuedRank, ...source } = row;
      changes.push({ ...source, issuedRank, comparisonRank: next.rank });
    }
  }
  return { ...comparison, state: 'COMPARED', changes };
}
