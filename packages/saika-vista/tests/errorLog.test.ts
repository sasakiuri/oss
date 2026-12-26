// SPDX-License-Identifier: Apache-2.0
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { errorLog } from '../src/main/errorLog';

import { cleanUp, temporaryDirectory } from './applicationFixtures';

afterEach(cleanUp);

describe('Vista error log', () => {
  it('appends each failure with its time and stack to logs/error.log in the data directory', async () => {
    const directory = await temporaryDirectory('vista-log-');
    const log = errorLog(directory);

    log('Main process failure (uncaughtException)', new Error('Display lost'));
    log('Startup failed', 'Storage unavailable');

    const lines = (await readFile(join(directory, 'logs', 'error.log'), 'utf8')).split('\n');
    expect(lines[0]).toMatch(
      /^\d{4}-\d\d-\d\dT[\d:.]+Z Main process failure \(uncaughtException\): Error: Display lost$/,
    );
    expect(lines[1]).toMatch(/^\s+at /);
    expect(lines).toContainEqual(expect.stringMatching(/Z Startup failed: Storage unavailable$/));
    expect(lines.at(-1)).toBe('');
  });

  it('moves a log over 5 MB aside before writing', async () => {
    const directory = await temporaryDirectory('vista-log-');
    const log = errorLog(directory);
    log('first', 'kept');
    await writeFile(join(directory, 'logs', 'error.log'), 'x'.repeat(5 * 1024 * 1024 + 1));

    log('second', 'new file');

    expect((await stat(join(directory, 'logs', 'error.1.log'))).size).toBe(5 * 1024 * 1024 + 1);
    expect(await readFile(join(directory, 'logs', 'error.log'), 'utf8')).toMatch(/Z second: new file\n$/);
  });

  it('ignores a log that cannot be written', async () => {
    const directory = await temporaryDirectory('vista-log-');
    await writeFile(join(directory, 'logs'), 'not a directory');

    expect(() => errorLog(directory)('failure', new Error('lost'))).not.toThrow();
  });
});
