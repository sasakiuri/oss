// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface ElectronBuilderConfig {
  linux?: {
    executableName?: string;
  };
}

describe('electron-builder configuration', () => {
  const config = JSON.parse(
    readFileSync(resolve(__dirname, '../../../electron-builder.json'), 'utf8'),
  ) as ElectronBuilderConfig;

  it('uses a path-safe Linux executable name', () => {
    expect(config.linux?.executableName).toMatch(/^[-A-Za-z0-9_. ]+$/);
  });

  it('restricts the packaged runtime to the application archive and disables external Node controls', () => {
    expect(config).toMatchObject({
      asar: true,
      electronFuses: {
        runAsNode: false,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        onlyLoadAppFromAsar: true,
        enableEmbeddedAsarIntegrityValidation: true,
      },
    });
  });
});
