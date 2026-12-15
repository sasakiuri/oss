// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { inspectLedger } from './ledger-format.mjs';
import { localLedgerPath } from './ledger-location.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function checkedFile(filename, expected) {
  const bytes = readFileSync(filename);
  if (!/^[a-f0-9]{64}$/.test(expected) || sha256(bytes) !== expected)
    throw new Error('SQLite build evidence checksum mismatch');
  return bytes;
}

export function checkWriterBuild(database, manifestFile, manifestSha256) {
  if (Boolean(manifestFile) !== Boolean(manifestSha256))
    throw new Error('Supply both the approved manifest and its independently verified SHA-256.');
  const db = new DatabaseSync(localLedgerPath(database), { readOnly: true });
  let observed;
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
    inspectLedger(db);
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='saika_writer_builds'").get())
      observed = db.prepare('SELECT observed_at,runtime FROM saika_writer_builds ORDER BY revision DESC LIMIT 1').get();
  } finally {
    db.close();
  }
  if (!observed) throw new Error('No SQLite build was recorded by an active writer of this ledger.');
  const runtime = JSON.parse(observed.runtime);
  const result = { observedAt: observed.observed_at, runtime };
  if (!manifestFile) return { ...result, status: 'MEASURED' };
  if (!runtime.images?.executable || Object.values(runtime.images).some((value) => !value))
    throw new Error('The loaded SQLite writer binaries could not all be identified.');
  const manifest = JSON.parse(checkedFile(manifestFile, manifestSha256));
  if (manifest.format !== 'saika-sqlite-builds-v1' || !Array.isArray(manifest.builds))
    throw new Error('Invalid approved SQLite build manifest.');
  const matches = manifest.builds.filter((entry) => {
    const options = entry.runtime?.compileOptions;
    return (
      Array.isArray(options) &&
      options.length > 0 &&
      isDeepStrictEqual({ ...entry.runtime, compileOptions: options.toSorted() }, runtime)
    );
  });
  if (matches.length !== 1)
    throw new Error('The recorded SQLite writer does not match one unambiguous approved build.');
  const { approvedBy, fixEvidence } = matches[0];
  if (
    typeof approvedBy !== 'string' ||
    !approvedBy.trim() ||
    typeof fixEvidence?.file !== 'string' ||
    !fixEvidence.file ||
    isAbsolute(fixEvidence.file)
  )
    throw new Error('The approved build needs an approver and a referenced fix evidence file.');
  const base = dirname(realpathSync(manifestFile));
  const evidence = realpathSync(resolve(base, fixEvidence.file));
  const path = relative(base, evidence);
  if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path))
    throw new Error('Fix evidence must be inside the manifest directory.');
  if (!checkedFile(evidence, fixEvidence.sha256).length) throw new Error('The SQLite fix evidence is empty.');
  return {
    ...result,
    status: 'APPROVAL_MATCHED',
    checkedAt: new Date().toISOString(),
    manifestSha256,
    approvedBy,
    fixEvidence,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { database: { type: 'string' }, manifest: { type: 'string' }, sha256: { type: 'string' } },
  });
  if (!values.database) throw new Error('Supply --database LEDGER.');
  console.log(JSON.stringify(checkWriterBuild(values.database, values.manifest, values.sha256), null, 2));
}
