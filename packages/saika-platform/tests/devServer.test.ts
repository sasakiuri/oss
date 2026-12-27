// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { resolveDevServerUrl } from '../src/devServer';

describe('Electron development server', () => {
  it.each([
    ['http://localhost:5173', 'http://localhost:5173/'],
    ['https://LOCALHOST:5174/', 'https://localhost:5174/'],
    ['http://127.0.0.1:5176/', 'http://127.0.0.1:5176/'],
    ['http://[::1]:5174', 'http://[::1]:5174/'],
    ['https://localhost', 'https://localhost/'],
  ])('uses an unambiguous local origin for %s', (input, expected) => {
    expect(resolveDevServerUrl(false, input)).toBe(expected);
    expect(resolveDevServerUrl(true, input)).toBeNull();
  });

  it.each([
    undefined,
    '',
    'https://example.test/',
    'http://0.0.0.0:5174/',
    'http://localhost.example.test/',
    'http://localhost./',
    'http://127.1/',
    'http://2130706433/',
    'http://%6cocalhost/',
    'file://localhost/index.html',
    'ftp://localhost',
    'http://user:password@localhost/',
    'http://@localhost/',
    'http://localhost:0',
    'http://localhost:65536/',
    'http://localhost:/',
    'http://localhost/../',
    'http://localhost/path',
    'http://localhost/?screen=one',
    'http://localhost/#fragment',
    'http://localhost\\other',
    'http://local\thost',
    ' http://localhost',
    'http://localhost/\n',
  ])('keeps the renderer bundled for %j', (input) => {
    expect(resolveDevServerUrl(false, input)).toBeNull();
  });
});
