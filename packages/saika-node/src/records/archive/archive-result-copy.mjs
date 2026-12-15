// SPDX-License-Identifier: MIT
// @ts-check
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readLocalRecord } from '../../client/office-client.mjs';
import { validateRecord } from '../../wire.mjs';
import { readQualificationRows, reportLines } from '../results/qualification-table.mjs';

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

function comparePapers(paperFiles, sourceDigests) {
  const sources = new Set(sourceDigests);
  const missing = new Set(sources);
  const papers = paperFiles.map((filename) => {
    const { digest, sizeBytes } = readCopy(filename);
    missing.delete(digest);
    return { filename, digest, sizeBytes, matchesReferencedSource: sources.has(digest) };
  });
  return { missingSourceDigests: sourceDigests ? [...missing] : null, papers };
}

export async function inspectVenueReturn(document, paperFiles, expectedSha256) {
  const bytes = await readLocalRecord(document);
  const documentDigest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256 !== undefined && documentDigest !== 'sha256:' + expectedSha256)
    throw new Error('Venue return differs from the independent document digest.');
  const sheet = validateRecord('VenueResultSheet', parseWireJson(bytes));
  const entries = new Set(),
    versions = new Set(),
    sources = new Set(),
    entriesWithoutSourceDigest = [];
  for (const { entryId, resultRevisionId, reportedResult, qualification } of sheet.entries) {
    if (!reportedResult.trim() || entries.has(entryId) || versions.has(resultRevisionId))
      throw new Error('Expected distinct entries and result revisions with a written result.');
    entries.add(entryId);
    versions.add(resultRevisionId);
    if (qualification) sources.add(qualification.sourceDigest);
    else entriesWithoutSourceDigest.push(entryId);
  }
  return {
    state: 'PARTIAL_EVIDENCE',
    ...sheet,
    documentDigest,
    independentDocumentDigestMatched: expectedSha256 === undefined ? null : true,
    filingStatus: 'UNCONFIRMED',
    publicationStatus: 'UNCONFIRMED',
    rulings: 'NOT_AVAILABLE_FROM_RETURN',
    applicationHistory: 'NOT_AVAILABLE_FROM_RETURN',
    commandHistory: 'NOT_AVAILABLE_FROM_RETURN',
    entriesWithoutSourceDigest,
    ...comparePapers(paperFiles, sources),
  };
}

export function inspectResultCopy(document, paperFiles, expectedSha256) {
  const { information: copy, digest: documentDigest } = readCopy(document, readResult);
  if (expectedSha256 !== undefined && documentDigest !== 'sha256:' + expectedSha256)
    throw new Error('Result copy differs from the independent document digest.');
  return {
    state: 'PARTIAL_EVIDENCE',
    ...copy,
    documentDigest,
    independentDocumentDigestMatched: expectedSha256 === undefined ? null : true,
    publicationStatus: 'UNCONFIRMED',
    rulings: 'NOT_AVAILABLE_FROM_RESULT',
    acquisitionHistory: 'NOT_AVAILABLE_FROM_RESULT',
    ...comparePapers(
      paperFiles,
      copy.entries?.map((row) => row.sourceDigest),
    ),
  };
}
