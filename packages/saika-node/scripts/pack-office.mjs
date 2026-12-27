// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { requireOfficeRuntime } from '../src/app/office-runtime.mjs';

import { vendorOfficeProtocol } from './office-sdk.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { values } = parseArgs({ options: { output: { type: 'string' } } });
if (!values.output || !process.env.npm_execpath)
  throw new Error('Run npm run pack:office --workspace=@sasakiuri/saika-node -- --output DIRECTORY.');
const output = resolve(process.env.INIT_CWD ?? process.cwd(), values.output);
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');
const repo = await json(join(root, 'package.json'));
function npm(cwd, args) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
}
requireOfficeRuntime(process.versions.node);
if (npm(root, ['--version']).trim() !== repo.volta.npm) throw new Error(`Build with npm ${repo.volta.npm}.`);
const nodePath = 'packages/saika-node';
const protocolPath = 'packages/saika-protocol';
const app = await json(join(root, nodePath, 'package.json'));
const protocol = await json(join(root, protocolPath, 'package.json'));
await mkdir(output, { recursive: true });
const work = await mkdtemp(join(output, '.saika-office-pack-'));
const install = join(work, 'install'),
  stage = join(work, 'stage');
try {
  for (const pkg of [nodePath, protocolPath]) {
    await mkdir(join(install, pkg), { recursive: true });
    await copyFile(join(root, pkg, 'package.json'), join(install, pkg, 'package.json'));
  }
  await writeJson(join(install, 'package.json'), {
    name: repo.name,
    version: repo.version,
    private: true,
    workspaces: [nodePath, protocolPath],
    overrides: repo.overrides,
  });
  await copyFile(join(root, 'package-lock.json'), join(install, 'package-lock.json'));
  npm(install, [
    'ci',
    '--workspaces',
    '--offline',
    '--omit=dev',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--bin-links=false',
  ]);
  await mkdir(join(stage, nodePath, 'deploy'), { recursive: true });
  await rename(join(install, 'node_modules'), join(stage, 'node_modules'));
  const dependencies = join(stage, 'node_modules');
  // npm creates workspace links for development. Portable media must contain the actual runtime files.
  for (const pkg of [app, protocol]) await unlink(join(dependencies, pkg.name));
  await vendorOfficeProtocol(join(root, protocolPath), join(dependencies, protocol.name));
  await cp(join(root, nodePath, 'src'), join(stage, nodePath, 'src'), {
    recursive: true,
    filter: async (source) => {
      const stat = await lstat(source);
      return !basename(source).startsWith('.') && (stat.isDirectory() || (stat.isFile() && source.endsWith('.mjs')));
    },
  });
  for (const file of [
    'LICENSE',
    'README.md',
    'venue-exchange.md',
    'deploy/saika-node.service',
    'deploy/paper-intake.html',
    'deploy/book-status.html',
  ]) {
    await copyFile(join(root, nodePath, file), join(stage, nodePath, file));
  }
  await mkdir(join(stage, protocolPath, 'contracts/v3'), { recursive: true });
  for (const file of ['openapi.yaml', 'wire.schema.json', 'venue-signature-vector.json']) {
    await copyFile(join(root, protocolPath, 'contracts/v3', file), join(stage, protocolPath, 'contracts/v3', file));
  }
  await copyFile(join(root, nodePath, 'LICENSE'), join(stage, 'LICENSE'));
  const lockHash = createHash('sha256')
    .update(await readFile(join(install, 'package-lock.json')))
    .digest('hex');
  await writeJson(join(stage, 'package.json'), {
    name: app.name,
    version: app.version,
    description: app.description,
    private: true,
    license: app.license,
    type: 'module',
    engines: { node: process.versions.node },
    dependencies: app.dependencies,
    bundleDependencies: true,
    files: ['packages', 'distribution.json', 'LICENSE'],
  });
  const { officeProtocol } = await import(pathToFileURL(join(stage, nodePath, 'src/app/office-protocol.mjs')));
  await writeJson(join(stage, 'distribution.json'), {
    officeProtocolSha256: officeProtocol().sha256,
    node: process.versions.node,
    npm: repo.volta.npm,
    lockSha256: lockHash,
  });
  const [packed] = JSON.parse(
    npm(stage, ['pack', '--workspaces=false', '--offline', '--ignore-scripts', '--json', '--pack-destination', work]),
  );
  const archive = join(work, packed.filename);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  await copyFile(archive, join(output, packed.filename), constants.COPYFILE_EXCL);
  console.log(hash.digest('hex') + '  ' + packed.filename);
} finally {
  await rm(work, { recursive: true, force: true });
}
