// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';

import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from 'next/constants';
import { beforeEach, expect, it, vi } from 'vitest';

import docsConfig from '../../next.config';

vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
}));

const manifest = vi.mocked(readFileSync);
const proxy = vi.mocked(existsSync);
const server = { pageExtensions: ['tsx', 'ts', 'server.ts', 'server.tsx'] };
const routes = { functions: { '/_middleware': { runtime: 'nodejs' } } };

beforeEach(() => {
  manifest.mockReset();
  proxy.mockReset().mockReturnValue(true);
});

it.each([
  { output: 'export', pageExtensions: ['tsx', 'ts'] },
  { output: 'export', ...server },
  { pageExtensions: ['tsx', 'ts'] },
  { pageExtensions: 'server.ts' },
  {},
])('refuses static or unrecognized output even if old proxy files remain', (config) => {
  manifest.mockReturnValueOnce(JSON.stringify({ config })).mockReturnValue(JSON.stringify(routes));
  expect(() => docsConfig(PHASE_PRODUCTION_SERVER)).toThrow(/Static exports/);
});

it.each([{}, { functions: {} }, { functions: { '/_middleware': {} } }])(
  'refuses server output without a registered proxy',
  (incomplete) => {
    manifest.mockReturnValueOnce(JSON.stringify({ config: server })).mockReturnValueOnce(JSON.stringify(incomplete));
    expect(() => docsConfig(PHASE_PRODUCTION_SERVER)).toThrow(/Missing preview/);
  },
);

it('requires the registered proxy module to be present', () => {
  manifest.mockReturnValueOnce(JSON.stringify({ config: server })).mockReturnValueOnce(JSON.stringify(routes));
  proxy.mockReturnValue(false);
  expect(() => docsConfig(PHASE_PRODUCTION_SERVER)).toThrow(/Missing preview/);
});

it('fails closed for unreadable and malformed manifests', () => {
  manifest.mockImplementationOnce(() => {
    throw new Error('Missing manifest');
  });
  expect(() => docsConfig(PHASE_PRODUCTION_SERVER)).toThrow('Missing manifest');
  manifest.mockReturnValueOnce(JSON.stringify({ config: server })).mockReturnValueOnce('{');
  expect(() => docsConfig(PHASE_PRODUCTION_SERVER)).toThrow(SyntaxError);
});

it.each([undefined, 'standalone'])('accepts a server build with proxy support', (output) => {
  manifest
    .mockReturnValueOnce(JSON.stringify({ config: { ...server, output } }))
    .mockReturnValueOnce(JSON.stringify(routes));
  expect(docsConfig(PHASE_PRODUCTION_SERVER)).toBeDefined();
  const directory = new URL('../../.next/', import.meta.url);
  expect(manifest).toHaveBeenNthCalledWith(1, new URL('required-server-files.json', directory), 'utf8');
  expect(manifest).toHaveBeenNthCalledWith(2, new URL('server/functions-config-manifest.json', directory), 'utf8');
  expect(proxy).toHaveBeenCalledWith(new URL('server/middleware.js', directory));
});

it('can build or develop without reading an earlier build', () => {
  expect(docsConfig(PHASE_PRODUCTION_BUILD)).toBeDefined();
  expect(docsConfig(PHASE_DEVELOPMENT_SERVER)).toBeDefined();
  expect(manifest).not.toHaveBeenCalled();
  expect(proxy).not.toHaveBeenCalled();
});
