// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { browserEnvironment } from './lib/browser-env.mjs';
import { startStorybookServer } from './lib/storybook-server.mjs';

const require = createRequire(import.meta.url);
const server = await startStorybookServer();
try {
  const runner = spawn(
    process.execPath,
    [
      require.resolve('@storybook/test-runner/dist/test-storybook.js'),
      '--url',
      server.url,
      '--maxWorkers',
      '2',
      '--junit',
    ],
    {
      stdio: 'inherit',
      env: {
        ...browserEnvironment(),
        CI: process.env.CI,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH,
        JEST_JUNIT_OUTPUT_DIR: 'reports/storybook',
        JEST_JUNIT_OUTPUT_NAME: 'storybook.xml',
      },
    },
  );
  process.exitCode = await new Promise((resolve, reject) => {
    runner.on('error', reject);
    runner.on('exit', (code) => resolve(code ?? 1));
  });
} finally {
  await server.close();
}
