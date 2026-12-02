// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { readQualificationRows, reportLines } from './qualification-table.mjs';
import { validateRecord } from './wire.mjs';

function* documentChunks(fd, size, hash) {
  const buffer = Buffer.alloc(64 * 1024);
  let offset = 0;
  for (;;) {
    const count = readSync(fd, buffer, 0, buffer.length, offset);
    if (!count) break;
    offset += count;
    if (offset > size) throw new Error('Result copy changed during inspection.');
    const bytes = buffer.subarray(0, count);
    hash.update(bytes);
    yield bytes;
  }
  if (offset !== size) throw new Error('Result copy changed during inspection.');
}

function printedEdition(header) {
  const title = header?.match(/^<!doctype html><html lang="ja"><meta charset="utf-8"><title>([^<]+)<\/title>/)?.[1];
  const bulletin = title === '会場提出成績（参考）';
  if (!bulletin && !['個人予選速報', '個人予選順位表', '個人予選順位表（最終結果候補）'].includes(title))
    throw new Error('Unrecognized Saika result copy.');
  const match = header.match(
    /<p>公表予定 ID ([^ <]+) ／ 予定版 ([0-9]+)(?: ／ |<\/p><p>)候補 ID ([^ <]+) ／ 対象 ([^ <]+)<\/p>/,
  );
  if (!match) throw new Error('Missing publication identity or edition in result copy.');
  return {
    form: bulletin ? 'VENUE_REPORTED_INFORMATION' : 'ADJUDICATED_INDIVIDUAL_QUALIFICATION',
    publicationId: validateRecord('Id', match[1]),
    edition: validateRecord('Counter', match[2]),
    candidateId: validateRecord('Id', match[3]),
    scopeId: validateRecord('Id', match[4]),
  };
}

function readCopy(filename, inspect) {
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Expected a regular local file.');
    const hash = createHash('sha256');
    const chunks = documentChunks(fd, stat.size, hash);
    const information = inspect?.(chunks);
    // A header-only inspection, or a paper comparison, still hashes the entire file.
    for (let step = chunks.next(); !step.done; step = chunks.next()) {}
    return { information, digest: 'sha256:' + hash.digest('hex'), sizeBytes: String(stat.size) };
  } finally {
    closeSync(fd);
  }
}

function readResult(chunks) {
  const lines = reportLines(chunks, 64 * 1024);
  const edition = printedEdition(lines.next().value);
  if (edition.form === 'VENUE_REPORTED_INFORMATION') return { ...edition, entries: null };
  const entries = [...readQualificationRows(lines).values()];
  for (const row of entries) {
    const reportedValue = row.rank === null ? /^(DNS|DNF|DSQ)$/ : /^(0|[1-9][0-9]*)\.[0-9]$/;
    if (!reportedValue.test(row.reportedTotal))
      throw new Error('Unrecognized reported value in the qualification table.');
  }
  return { ...edition, entries };
}

export function inspectResultCopy(document, paperFiles, expectedSha256) {
  const { information: copy, digest: documentDigest } = readCopy(document, readResult);
  if (expectedSha256 !== undefined && documentDigest !== 'sha256:' + expectedSha256)
    throw new Error('Result copy differs from the independent document digest.');
  const sources = new Set(copy.entries?.map((r) => r.sourceDigest));
  const missing = new Set(sources);
  const papers = [];
  for (const filename of paperFiles) {
    const { digest, sizeBytes } = readCopy(filename);
    papers.push({ filename, digest, sizeBytes, matchesReferencedSource: sources.has(digest) });
    missing.delete(digest);
  }
  return {
    state: 'PARTIAL_EVIDENCE',
    ...copy,
    documentDigest,
    independentDocumentDigestMatched: expectedSha256 === undefined ? null : true,
    publicationStatus: 'UNCONFIRMED',
    rulings: 'NOT_AVAILABLE_FROM_RESULT',
    acquisitionHistory: 'NOT_AVAILABLE_FROM_RESULT',
    missingSourceDigests: copy.entries ? [...missing] : null,
    papers,
  };
}
