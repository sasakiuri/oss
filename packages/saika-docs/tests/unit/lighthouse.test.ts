// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  close: vi.fn(),
  temp: vi.fn(),
  remove: vi.fn(),
  write: vi.fn(),
  kill: vi.fn(),
  launch: vi.fn(),
  audit: vi.fn(),
}));
vi.mock('../../scripts/server.mjs', () => ({ startServer: mocks.start }));
vi.mock('node:fs/promises', () => ({ mkdir: vi.fn(), mkdtemp: mocks.temp, rm: mocks.remove, writeFile: mocks.write }));
vi.mock('@playwright/test', () => ({ chromium: { executablePath: () => '' } }));
vi.mock('chrome-launcher', () => ({ launch: mocks.launch }));
vi.mock('lighthouse', () => ({ default: mocks.audit }));
vi.mock('lighthouse/core/config/desktop-config.js', () => ({ default: {} }));
vi.mock('../../lighthouse.config.mjs', () => ({
  default: { profiles: { desktop: {} }, pages: { home: '/' }, runs: 1, minimum: {} },
}));

const script = '../../scripts/lighthouse.mjs';
const original = process.argv;
beforeEach(() => {
  vi.stubEnv('DOCS_PREVIEW_AUTH', '0');
  mocks.launch.mockResolvedValue({ kill: mocks.kill });
  mocks.audit.mockRejectedValue(new Error('audit failed'));
});
afterEach(() => {
  process.argv = original;
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.resetAllMocks();
});

it('keeps authenticated previews out of Lighthouse and its reports', async () => {
  vi.stubEnv('DOCS_PREVIEW_AUTH', '1');
  await expect(import(script)).rejects.toThrow('unauthenticated local build');
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.launch).not.toHaveBeenCalled();
  expect(mocks.write).not.toHaveBeenCalled();
});

it('uses the browser sandbox without forwarding headers or build secrets', async () => {
  vi.stubEnv('PREVIEW_AUTH_PASSWORD', 'unused');
  vi.stubEnv('SENTRY_AUTH_TOKEN', 'unused');
  vi.stubEnv('LANG', 'ja_JP.UTF-8');
  mocks.start.mockResolvedValue({ url: 'http://localhost', headers: { Authorization: 'private' }, close: mocks.close });
  mocks.temp.mockResolvedValue('profile');
  await expect(import(script)).rejects.toThrow('audit failed');
  const { chromeFlags, envVars } = mocks.launch.mock.calls[0]![0];
  expect(chromeFlags).not.toContain('--no-sandbox');
  expect(envVars).toHaveProperty('LANG', 'ja_JP.UTF-8');
  expect(envVars).not.toHaveProperty('PREVIEW_AUTH_PASSWORD');
  expect(envVars).not.toHaveProperty('SENTRY_AUTH_TOKEN');
  expect(mocks.audit.mock.calls[0]![1]).not.toHaveProperty('extraHeaders');
});

it('rejects an unknown profile before acquiring resources', async () => {
  process.argv = [...original, '--profile=missing'];
  await expect(import(script)).rejects.toThrow('Unknown Lighthouse profile');
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.temp).not.toHaveBeenCalled();
});

it('closes the server when profile creation fails', async () => {
  mocks.start.mockResolvedValue({ close: mocks.close });
  mocks.temp.mockRejectedValue(new Error('profile failed'));
  await expect(import(script)).rejects.toThrow('profile failed');
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.remove).not.toHaveBeenCalled();
});

it.each(['summary', 'kill'])('releases remaining resources after a %s failure', async (failure) => {
  mocks.start.mockResolvedValue({ url: 'http://localhost', close: mocks.close });
  mocks.temp.mockResolvedValue('profile');
  const broken = failure === 'summary' ? mocks.write : mocks.kill;
  broken.mockRejectedValue(new Error(failure));
  await expect(import(script)).rejects.toThrow(failure);
  expect(mocks.kill).toHaveBeenCalledOnce();
  expect(mocks.close).toHaveBeenCalledOnce();
  expect(mocks.remove).toHaveBeenCalledWith('profile', { recursive: true, force: true });
});
