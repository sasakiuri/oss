// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { vendorOfficeProtocol } from '../scripts/office-sdk.mjs';
import { officeModules, officeProtocol } from '../src/office-protocol.mjs';

const protocolRoot = fileURLToPath(new URL('../../saika-protocol/', import.meta.url));

test('the office SDK modules are the named v3 exports of the protocol package', async () => {
  const manifest = JSON.parse(await readFile(join(protocolRoot, 'package.json'), 'utf8'));
  const modules = officeModules(manifest.exports);
  assert.ok(modules.includes('v3/json'));
  assert.ok(modules.every((name) => /^v3(?:-node)?\/[a-z-]+$/.test(name)));
  assert.deepEqual(
    officeModules({ './v3': './w.ts', './v3/a': './a.ts', './v3-node/b': './b.ts', './v3/c/*': './c', './v3/d': null }),
    ['v3-node/b', 'v3/a'],
  );
});

test('the vendored office SDK loads from portable media and its digest covers only runtime files', async (t) => {
  const root = await mkdtemp(
    join(process.env.SAIKA_TEST_WORKDIR || process.env.TMPDIR || process.cwd(), '.saika-office-sdk-'),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const vendor = join(root, 'node_modules/@sasakiuri/saika-protocol');
  const nodeSource = join(root, 'packages/saika-node/src');
  await vendorOfficeProtocol(protocolRoot, vendor);
  await mkdir(nodeSource, { recursive: true });
  await copyFile(new URL('../src/office-protocol.mjs', import.meta.url), join(nodeSource, 'office-protocol.mjs'));
  const media = await import(pathToFileURL(join(nodeSource, 'office-protocol.mjs')));

  const installed = media.officeProtocol();
  const development = officeProtocol();
  assert.deepEqual(Object.keys(installed.files), Object.keys(development.files));
  for (const name of officeModules(JSON.parse(await readFile(join(vendor, 'package.json'), 'utf8')).exports)) {
    const vendored = await import(pathToFileURL(join(vendor, name + '.mjs')));
    const source = await import('@sasakiuri/saika-protocol/' + name);
    assert.deepEqual(Object.keys(vendored).sort(), Object.keys(source).sort(), name);
  }

  const manifestFile = join(vendor, 'package.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  await writeFile(manifestFile, JSON.stringify({ ...manifest, version: '9.9.9', scripts: { test: 'true' } }));
  assert.equal(media.officeProtocol().sha256, installed.sha256);
  media.requireOfficeProtocol(installed.sha256);

  const schema = join(vendor, 'contracts/v3/wire.schema.json');
  await writeFile(schema, (await readFile(schema, 'utf8')) + '\n');
  assert.notEqual(media.officeProtocol().sha256, installed.sha256);
  assert.throws(() => media.requireOfficeProtocol(installed.sha256), /installed office protocol differs/);
});
