// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';

import { expect, test } from '@playwright/test';

import { closeLane, launchLane, type RunningLane } from './fixtures';

test.describe('Saika Lane App', () => {
  let running: RunningLane | undefined;

  test.afterEach(async () => closeLane(running));

  test('should launch the app and display the main window', async () => {
    running = await launchLane();
    const page = await running.app.firstWindow();
    await expect(page).toHaveTitle('Saika Lane');
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(await page.evaluate(() => window.electronAPI.appVersion)).toBe(version);
    expect(await running.app.evaluate(({ app }) => app.getVersion())).toBe(version);
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByText('No session started', { exact: true })).toHaveCount(0);
  });

  test('limits the print preview to its assigned score sheet', async () => {
    running = await launchLane();
    const page = await running.app.firstWindow();
    const opened = running.app.waitForEvent('window');
    const result = await page.evaluate(() => window.electronAPI.report.openPrintWindow({ sessionId: 'current' }));
    expect(result.success).toBe(true);
    const preview = await opened;
    await preview.waitForURL(/print\.html\?/);
    for (const screen of [page, preview]) {
      const csp = screen.locator('meta[http-equiv="Content-Security-Policy"]');
      await expect(csp).toHaveAttribute('content', /(?:^|;\s*)connect-src 'self'(?:;|$)/);
      await expect(csp).toHaveAttribute('content', /form-action 'none'/);
      await expect(csp).toHaveAttribute('content', /frame-src 'none'/);
    }
    const access = await preview.evaluate(async () => {
      const api = window.electronAPI;
      const sessionId = new URLSearchParams(location.search).get('sessionId')!;
      const assigned = await api.report.getScoreSheet({ sessionId });
      const other = await api.report.getScoreSheet({ sessionId: sessionId + '-other' });
      const ready = await api.report.printReady({});
      return {
        exposed: Object.keys(api),
        methods: Object.keys(api.report).sort(),
        assigned: assigned.success,
        other: other.success ? null : other.error.code,
        ready: ready.error?.code,
      };
    });
    expect(access).toEqual({
      exposed: ['report'],
      methods: ['getScoreSheet', 'printReady'],
      assigned: true,
      other: 'IPC_FORBIDDEN',
      ready: 'IPC_FORBIDDEN',
    });
  });

  test('persists settings through the bridge without replacing its Lane identity', async () => {
    running = await launchLane();
    const page = await running.app.firstWindow();
    const initial = await page.evaluate(async () => {
      const api = window.electronAPI.settings;
      const response = await api.getAppSettings();
      if (!response.success) throw new Error(response.error.message);
      const saved = await api.saveAppSettings({
        settings: {
          ...response.data,
          userPreferences: { ...response.data.userPreferences, laneNumber: 12, audioVolume: 35 },
          mqtt: { ...response.data.mqtt, laneId: '22222222-2222-4222-8222-222222222222' },
        },
      });
      if (!saved.success) throw new Error(saved.error?.message ?? 'Settings save failed without an error message');
      return response.data;
    });
    await page.reload();
    const persisted = await page.evaluate(async () => {
      const response = await window.electronAPI.settings.getAppSettings();
      if (!response.success) throw new Error(response.error.message);
      return response.data;
    });
    expect(persisted.userPreferences).toMatchObject({ laneNumber: 12, audioVolume: 35 });
    expect(persisted.mqtt.laneId).toBe(initial.mqtt.laneId);
  });
});
