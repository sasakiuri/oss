// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { isAdoptedRuleRef } from './procedure-validation.mjs';
import { ApiError, validateRecord } from './wire.mjs';

const policyMediaType = 'application/vnd.saika.qualification-ranking-policy+json';

// candidateSources already checked each exact manifest against the current register inside this transaction.
export function qualificationPolicy(store, workspace, plan) {
  const lookup = store.db.prepare(`SELECT principal,record FROM authority_registry
    WHERE workspace=? AND meet=? AND kind='rules' AND id=? AND version=?`);
  let selected = null;
  for (const rule of plan.basis.filter((dep) => dep.kind === 'RULE')) {
    const row = lookup.get(workspace, plan.scope.meetId, rule.id, BigInt(rule.revision));
    const manifest = JSON.parse(row.record);
    if (manifest.scoreAuthority !== 'MANUAL_ADJUDICATED') return null;
    const hash = manifest.calculationBundleDigest;
    if (selected && selected.digest !== hash) return null;
    if (!selected) {
      let file;
      try {
        file = store.blobs.content(workspace, row.principal, hash, manifest.scope, policyMediaType);
      } catch (error) {
        if (error.code === 'NOT_FOUND') return null;
        throw error;
      }
      if (file.size > 262144) return null;
      const bytes = Buffer.concat([...file.chunks]);
      if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== hash)
        throw new ApiError(503, 'STORAGE_FAULT');
      let policy;
      try {
        policy = validateRecord('QualificationRankingPolicy', parseWireJson(bytes));
      } catch {
        throw new ApiError(409, 'INVALID_QUALIFICATION_POLICY');
      }
      if (
        policy.scopeId !== plan.scopeId ||
        policy.tieBreaks.includes('REVERSE_SERIES_X10') !== (policy.seriesCount !== null)
      )
        throw new ApiError(409, 'QUALIFICATION_POLICY_MISMATCH');
      selected = { policy, digest: hash };
    }
    if (!isAdoptedRuleRef(manifest, selected.policy.ruleRef)) throw new ApiError(409, 'QUALIFICATION_RULE_NOT_ADOPTED');
  }
  return selected;
}

function orderTies(group, policy, depth) {
  if (group.length <= 1) return [group];
  const criterion = policy.tieBreaks[depth];
  if (!criterion) {
    if (policy.completeTie === 'REQUIRE_DECISION')
      throw new ApiError(
        409,
        'QUALIFICATION_TIE_DECISION_REQUIRED',
        'An appointed decision is required for the tie including entry ' + group[0].entry,
      );
    return [group];
  }
  const buckets = new Map();
  for (const row of group) {
    const { innerTens, seriesTotalsX10 } = row.result;
    let key;
    if (criterion === 'INNER_TENS') {
      if (innerTens === null)
        throw new ApiError(409, 'QUALIFICATION_INNER_TENS_REQUIRED', 'Missing inner-ten count for entry ' + row.entry);
      key = String(innerTens).padStart(10, '0');
    } else {
      if (seriesTotalsX10?.length !== policy.seriesCount)
        throw new ApiError(
          409,
          'QUALIFICATION_SERIES_REQUIRED',
          'Missing ordered series totals for entry ' + row.entry,
        );
      // Fixed-width nonnegative integers preserve the numeric order of each countback column.
      key = seriesTotalsX10
        .toReversed()
        .map((n) => String(n).padStart(10, '0'))
        .join('');
    }
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row);
  }
  return [...buckets.keys()]
    .sort()
    .reverse()
    .flatMap((key) => orderTies(buckets.get(key), policy, depth + 1));
}

export function* qualificationStandings(db, reservation, cut) {
  const { policy, digest } = cut.qualification;
  const criteria = [
    '合計点',
    ...policy.tieBreaks.map((key) => (key === 'INNER_TENS' ? 'インナーテン数' : '最後のシリーズからの得点比較')),
  ];
  const release = cut.procedure?.resultRelease;
  const title = release ? '個人予選順位表' : '個人予選順位表（最終結果候補）';
  yield '<!doctype html><html lang="ja"><meta charset="utf-8"><title>' +
    title +
    '</title><h1>' +
    title +
    '</h1>' +
    (release ? '<p>公表状態の確認先 /api/v3/publications/' + reservation.publication + '/status</p>' : '') +
    '<p>公表予定 ID ' +
    reservation.publication +
    ' ／ 予定版 ' +
    reservation.edition +
    ' ／ 候補 ID ' +
    reservation.candidate +
    ' ／ 対象 ' +
    cut.scopeId +
    '</p><p>計算規則 ' +
    digest +
    '</p><p>比較順 ' +
    criteria.join(' → ') +
    ' ／ 完全同点時 ' +
    (policy.completeTie === 'SHARED_RANK' ? '同順位' : '役員の判断') +
    '</p>\n';
  const read = db.prepare(`SELECT m.entry,m.version,q.record FROM venue_result_members m
    LEFT JOIN venue_qualification_results q ON q.workspace=m.workspace AND q.version=m.version
    WHERE m.workspace=? AND m.submission=? AND m.entry>? ORDER BY m.entry LIMIT 64`);
  const groups = new Map(),
    classified = [];
  for (const source of cut.sources) {
    let after = '',
      count = 0;
    for (;;) {
      const rows = read.all(reservation.workspace, source.submissionId, after);
      if (!rows.length) break;
      for (const { entry, version, record } of rows) {
        if (!record)
          throw new ApiError(409, 'QUALIFICATION_RECORD_REQUIRED', 'Missing adjudicated record for entry ' + entry);
        const result = JSON.parse(record);
        if (result.status === 'UNINTERPRETED')
          throw new ApiError(409, 'RESULT_TECHNICAL_INPUT_PENDING', 'Uninterpreted original for entry ' + entry);
        const row = { entry, version, result, submission: source.submissionId };
        if (result.status === 'RANKED') {
          if (!groups.has(result.totalX10)) groups.set(result.totalX10, []);
          groups.get(result.totalX10).push(row);
        } else classified.push(row);
      }
      after = rows.at(-1).entry;
      count += rows.length;
      yield null;
    }
    if (String(count) !== source.expectedEntries) throw new ApiError(409, 'QUALIFICATION_REGISTER_INCOMPLETE');
  }
  yield '<table><thead><tr><th>順位</th><th>エントリー ID</th><th>合計</th><th>インナーテン</th><th>シリーズ順の得点（0.1 点単位）</th><th>会場提出 ID</th><th>成績版 ID</th><th>原資料の SHA-256</th></tr></thead><tbody>\n';
  const renderRow = (rank, row) => {
    const r = row.result;
    const score = r.status === 'RANKED' ? (r.totalX10 / 10).toFixed(1) : r.status;
    return (
      '<tr><td>' +
      rank +
      '</td><td>' +
      row.entry +
      '</td><td>' +
      score +
      '</td><td>' +
      (r.innerTens ?? '—') +
      '</td><td>' +
      (r.seriesTotalsX10?.join(', ') ?? '—') +
      '</td><td>' +
      row.submission +
      '</td><td>' +
      row.version +
      '</td><td>' +
      r.sourceDigest +
      '</td></tr>\n'
    );
  };
  let rank = 1,
    batch = [];
  for (const total of [...groups.keys()].sort((a, b) => b - a)) {
    for (const tied of orderTies(groups.get(total), policy, 0)) {
      for (const row of tied) {
        batch.push(renderRow(rank, row));
        if (batch.length === 64) {
          yield batch.join('');
          batch = [];
        }
      }
      rank += tied.length;
    }
  }
  for (const row of classified) {
    batch.push(renderRow('—', row));
    if (batch.length === 64) {
      yield batch.join('');
      batch = [];
    }
  }
  yield batch.join('') + '</tbody></table></html>\n';
}
