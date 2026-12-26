// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';

import { officeContracts, officeModules } from '../src/app/office-protocol.mjs';

/**
 * Writes the protocol's office SDK as a runtime package: each office module as JavaScript at its subpath, the
 * office contracts, and a manifest that exports exactly those files.
 */
export async function vendorOfficeProtocol(source, target) {
  const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  const exports = {};
  for (const name of officeModules(manifest.exports)) {
    const from = manifest.exports['./' + name];
    if (!/^\.\/src\/[a-z0-9/-]+\.ts$/.test(from))
      throw new Error(`The office SDK export ./${name} must be a src module.`);
    const file = name + '.mjs';
    await mkdir(dirname(join(target, file)), { recursive: true });
    // Node does not strip TypeScript under node_modules. Use the same pinned runtime to emit JavaScript.
    await writeFile(join(target, file), stripTypeScriptTypes(await readFile(join(source, from), 'utf8')));
    exports['./' + name] = './' + file;
  }
  exports['./v3/contracts/*'] = './contracts/v3/*';
  await mkdir(join(target, 'contracts/v3'), { recursive: true });
  for (const file of officeContracts)
    await copyFile(join(source, 'contracts/v3', file), join(target, 'contracts/v3', file));
  await copyFile(join(source, 'LICENSE'), join(target, 'LICENSE'));
  const { name, version, license } = manifest;
  await writeFile(
    join(target, 'package.json'),
    JSON.stringify({ name, version, private: true, type: 'module', license, exports }, null, 2) + '\n',
  );
}
