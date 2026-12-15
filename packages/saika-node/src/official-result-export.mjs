// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { SaxesParser } from 'saxes';

import { readLocalRecord } from './office-client.mjs';
import { ApiError, validateRecord } from './wire.mjs';

export const maxOfficialResultBytes = 262144;

function fail(code) {
  throw new ApiError(422, code);
}

export function registeredExport(value, entries) {
  const profile = validateRecord('OfficialResultExportProfile', value);
  const ids = new Set(profile.competitors.map((c) => c.entryId));
  const codes = new Set(profile.competitors.map((c) => c.code));
  if (
    ids.size !== profile.competitors.length ||
    codes.size !== ids.size ||
    (entries && (entries.size !== ids.size || [...ids].some((id) => !entries.has(id))))
  )
    fail('INVALID_EXTERNAL_RESULT_REGISTER');
  return {
    ...profile,
    competitors: [...profile.competitors].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)),
  };
}

/** Read only the published individual total. Keep the issuer's bytes and identifiers with each edition. */
export function readOfficialResult(bytes, profile) {
  if (bytes.length > maxOfficialResultBytes) fail('EXTERNAL_RESULT_TOO_LARGE');
  const entries = new Map(profile.competitors.map(({ code, entryId }) => [code, entryId]));
  const rows = new Map();
  const xml = new SaxesParser({ xmlns: true });
  const path = [];
  let competition = false,
    current = null,
    version;
  xml.on('doctype', () => fail('INVALID_EXTERNAL_RESULT_XML'));
  xml.on('xmldecl', (d) => {
    if (d.encoding && d.encoding.toUpperCase() !== 'UTF-8') fail('INVALID_EXTERNAL_RESULT_XML');
  });
  xml.on('opentag', (tag) => {
    const name = tag.uri ? null : tag.local;
    path.push(name);
    if (path.length > 64) fail('INVALID_EXTERNAL_RESULT_XML');
    const attr = (key) => tag.attributes[key]?.value;
    if (path.length === 1) {
      if (
        name !== 'OdfBody' ||
        attr('DocumentType') !== 'DT_RESULT' ||
        attr('CompetitionCode') !== profile.competitionCode ||
        attr('DocumentCode') !== profile.documentCode ||
        attr('Source') !== profile.source ||
        attr('FeedFlag') !== profile.feedFlag
      )
        fail('EXTERNAL_RESULT_SOURCE_MISMATCH');
      if (attr('ResultStatus') !== 'OFFICIAL') fail('EXTERNAL_RESULT_NOT_OFFICIAL');
      version = validateRecord('PositiveCounter', attr('Version'));
    } else if (path.length === 2 && name === 'Competition') {
      if (competition) fail('INVALID_EXTERNAL_RESULT_XML');
      competition = true;
    } else if (path.length === 3 && path[1] === 'Competition' && name === 'Result') {
      const total = attr('Result');
      if (
        attr('IRM') !== undefined ||
        attr('ResultType') !== 'POINTS' ||
        !/^(0|[1-9][0-9]{0,8})(\.[0-9])?$/.test(total ?? '')
      )
        fail('UNSUPPORTED_EXTERNAL_RESULT_VALUE');
      current = { reportedResult: total };
    } else if (path.length === 4 && current && name === 'Competitor') {
      const entry = entries.get(attr('Code'));
      if (attr('Type') !== 'A' || !entry || current.entryId || rows.has(entry)) fail('EXTERNAL_RESULT_ROSTER_MISMATCH');
      current.entryId = entry;
    }
  });
  xml.on('closetag', () => {
    if (path.length === 3 && current) {
      if (!current.entryId) fail('EXTERNAL_RESULT_ROSTER_MISMATCH');
      rows.set(current.entryId, current);
      current = null;
    }
    path.pop();
  });
  try {
    xml.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    fail('INCOMPLETE_EXTERNAL_RESULT_XML');
  }
  if (!competition || rows.size !== entries.size) fail('EXTERNAL_RESULT_ROSTER_MISMATCH');
  return {
    version,
    documentDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    rows: [...rows.values()],
  };
}

async function inspectFile(file, profile) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(maxOfficialResultBytes)) fail('EXTERNAL_RESULT_TOO_LARGE');
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) fail('EXTERNAL_RESULT_FILE_CHANGED');
      offset += bytesRead;
    }
    const after = await stat(file, { bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      fail('EXTERNAL_RESULT_FILE_CHANGED');
    return { state: 'READY', ...readOfficialResult(bytes, profile) };
  } catch (error) {
    if (!(error instanceof ApiError) && !['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    return { state: 'WAITING', code: error.code };
  } finally {
    await handle?.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: { profile: { type: 'string' }, file: { type: 'string' }, watch: { type: 'boolean' } },
    });
    if (!values.profile || !values.file)
      throw new Error('Specify --profile FILE and --file RESULT.xml, with optional --watch.');
    const profile = registeredExport(parseWireJson(await readLocalRecord(values.profile)));
    let last, lastComplete;
    do {
      let result = await inspectFile(values.file, profile);
      if (result.state === 'READY') {
        if (
          lastComplete &&
          (BigInt(result.version) < BigInt(lastComplete.version) ||
            (result.version === lastComplete.version && result.documentDigest !== lastComplete.documentDigest))
        ) {
          result = { state: 'WAITING', code: 'EXTERNAL_RESULT_VERSION_STALE' };
        } else {
          lastComplete = { version: result.version, documentDigest: result.documentDigest };
        }
      }
      if (result.state === 'WAITING' && lastComplete) result.lastComplete = lastComplete;
      const line = JSON.stringify(result);
      if (line !== last)
        await new Promise((ok, bad) => process.stdout.write(line + '\n', (error) => (error ? bad(error) : ok())));
      last = line;
      if (!values.watch) {
        if (result.state !== 'READY') process.exitCode = 2;
        break;
      }
      await delay(1000);
    } while (true);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
