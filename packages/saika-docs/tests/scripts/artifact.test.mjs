// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { files, inventory, sha256, verifyArtifact } from '../../scripts/lib/artifact.mjs';

test('local work and agent instructions stay outside artifact source identity', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'saika-sources-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.local'));
  await mkdir(path.join(root, '.turbo'));
  await mkdir(path.join(root, '.wrangler'));
  const contents = [
    '.local/notes.md',
    '.turbo/turbo-build.log',
    '.wrangler/state.json',
    'AGENTS.local.md',
    'README.md',
    'wrangler.jsonc',
  ];
  for (const file of contents) await writeFile(path.join(root, file), '');
  assert.deepEqual(await files(root, '', true), ['README.md', 'wrangler.jsonc']);
  assert.deepEqual(
    (await inventory(root)).map(({ file }) => file),
    contents,
  );
});

test('artifact seal rejects modified, missing, extra and linked files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'saika-artifact-'));
  try {
    await writeFile(path.join(root, 'index.html'), '<!doctype html><title>Fixture</title>');
    const files = await inventory(root);
    await writeFile(
      path.join(root, 'artifact-manifest.json'),
      JSON.stringify({ files, treeHash: sha256(JSON.stringify(files)) }),
    );
    await verifyArtifact(root);
    await writeFile(path.join(root, 'extra.js'), 'extra');
    await assert.rejects(verifyArtifact(root), /file set/);
    await rm(path.join(root, 'extra.js'));
    await writeFile(path.join(root, 'index.html'), 'modified');
    await assert.rejects(verifyArtifact(root), /file set/);
    await rm(path.join(root, 'index.html'));
    await assert.rejects(verifyArtifact(root), /file set/);
    await symlink('/etc/passwd', path.join(root, 'index.html'));
    await assert.rejects(verifyArtifact(root), /symlink/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
