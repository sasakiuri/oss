// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { openSync, readSync, closeSync } from 'node:fs';
import { basename } from 'node:path';

function imageDigest(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const hash = createHash('sha256'),
      chunk = Buffer.allocUnsafe(256 * 1024);
    let count;
    while ((count = readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, count));
    return hash.digest('hex');
  } catch (error) {
    if (!['EACCES', 'EPERM', 'ENOENT'].includes(error.code)) throw error;
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

let writerImages;
function runtimeImages() {
  if (writerImages) return writerImages;
  const variables = process.config.variables;
  const images = { executable: imageDigest(process.platform === 'linux' ? '/proc/self/exe' : process.execPath) };
  const required = [];
  if (variables.node_shared !== false) required.push(['nodeLibrary', /^(?:libnode(?:\.|-)|node\.dll$)/i]);
  if (variables.node_shared_sqlite !== false)
    required.push(['sqliteLibrary', /^(?:libsqlite3(?:\.|-)|sqlite3\.dll$)/i]);
  if (required.length) {
    const libraries = process.report.getReport().sharedObjects;
    for (const [key, pattern] of required) {
      const matches = libraries.filter((path) => pattern.test(basename(path)));
      images[key] = matches.length === 1 ? imageDigest(matches[0]) : null;
    }
  }
  writerImages = images;
  return images;
}

export function sqliteRuntime(db) {
  const { sqlite, sqliteSourceId } = db
    .prepare('SELECT sqlite_version() AS sqlite, sqlite_source_id() AS sqliteSourceId')
    .get();
  const compileOptions = db
    .prepare('PRAGMA compile_options')
    .all()
    .map((row) => row.compile_options)
    .sort();
  return {
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    sqlite,
    sqliteSourceId,
    compileOptions,
    images: runtimeImages(),
  };
}

export function recordWriterRuntime(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS saika_writer_builds (
    revision INTEGER PRIMARY KEY,
    observed_at TEXT NOT NULL,
    runtime TEXT NOT NULL
  ) STRICT`);
  const runtime = JSON.stringify(sqliteRuntime(db));
  const previous = db.prepare('SELECT runtime FROM saika_writer_builds ORDER BY revision DESC LIMIT 1').get();
  if (previous?.runtime !== runtime)
    db.prepare('INSERT INTO saika_writer_builds(observed_at,runtime) VALUES(?,?)').run(
      new Date().toISOString(),
      runtime,
    );
}
