// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import config from '../../../electron-builder.json';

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
