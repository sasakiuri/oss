// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';

test('sealed public documents work offline with the installed service worker', async ({ page, context }) => {
  const base = process.env.NEXT_PUBLIC_BASE_PATH ?? '';
  const violations: string[] = [];
  // A library can catch a blocked operation without logging a console error.
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error('Content Security Policy violation', event.effectiveDirective);
    });
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy/.test(message.text())) violations.push(message.text());
  });
  await page.goto(`${base}/`);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), { timeout: 60000 });
  await context.setOffline(true);
  await page.goto(`${base}/getting-started/`);
  await expect(page.locator('main')).toBeVisible();
  await expect(page.locator('h1')).not.toBeEmpty();
  await page.reload();
  await expect(page.locator('h1')).not.toBeEmpty();
  // Open search for the first time after disconnecting, without an in-memory index.
  await page.getByRole('button', { name: '文書を検索', exact: true }).click();
  await page.getByLabel('検索キーワード').fill('Director バックアップ');
  const first = page.getByRole('list', { name: '検索結果' }).getByRole('link').first();
  await expect(first).toContainText('Director のバックアップと復元');
  await first.click();
  await expect(page.locator('main h2:target')).toContainText('Director のバックアップと復元');
  expect(violations).toEqual([]);
});
