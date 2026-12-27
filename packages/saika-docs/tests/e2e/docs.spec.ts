// SPDX-License-Identifier: Apache-2.0
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('reads documents and follows nested links', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page).toHaveTitle('Saika Docs');
  await expect(page.locator('link[rel=alternate][type="application/rss+xml"]')).toHaveAttribute('href', /\/rss\.xml$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Saika Docs');
  await page.locator('main').getByRole('link', { name: '導入と接続', exact: true }).click();
  await expect(page).toHaveURL(/\/getting-started\/$/);
  await page.locator('[data-diagram-source]').first().scrollIntoViewIfNeeded();
  await expect(page.locator('.mermaid svg')).toHaveCount(1);
  await page.goto('/lane/devices/kohto/bpt216/');
  await page.locator('main').getByRole('link', { name: 'JRSF_BP_10M', exact: true }).click();
  await expect(page).toHaveURL(/\/common\/target-spec\/#/);
  await expect(page.locator('main h1')).toBeVisible();
  expect(errors).toEqual([]);
});

test('uses the preloaded Japanese font for headings even when it arrives late', async ({ page }) => {
  const fonts = Promise.withResolvers<void>();
  await page.route('**/*.woff2', async (route) => {
    await fonts.promise;
    await route.continue();
  });
  try {
    await page.goto('/getting-started/', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('main h1')).toBeVisible();
  } finally {
    fonts.resolve();
  }
  const styles = await page.locator('main .prose :is(h1, h2, h3)').evaluateAll(async (headings) => {
    await document.fonts.ready;
    const body = getComputedStyle(document.body);
    const subset = body.getPropertyValue('--font-reading').split(',')[0]?.trim().replaceAll('"', '');
    const font = [...document.fonts].find((face) => face.family.replaceAll('"', '') === subset);
    return {
      body: body.fontFamily,
      headings: [...new Set(headings.map((heading) => getComputedStyle(heading).fontFamily))],
      display: font?.display,
      status: font?.status,
    };
  });
  expect(styles.headings).toEqual([styles.body]);
  expect(styles.display).toBe('swap');
  expect(styles.status).toBe('loaded');
});

test('searches Japanese text and closes with Escape', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '文書を検索', exact: true }).click();
  await page.getByLabel('検索キーワード').fill('射座');
  const results = page.getByRole('list', { name: '検索結果' }).getByRole('link');
  await expect(results.first()).toBeVisible();
  await page.getByRole('button', { name: '次の 20 件を表示' }).click();
  await expect(results.nth(20)).toBeFocused();
  await page.getByLabel('検索キーワード').fill('Director バックアップ');
  await expect(results.first()).toHaveAttribute('href', /\/director\/results\/#director-/);
  await expect(results.first()).toContainText('Director のバックアップと復元');
  await page.getByLabel('検索キーワード').fill('STOP / UNLOAD');
  await expect(results.first()).toHaveAttribute('href', /\/director\/operations\/#/);
  await expect(results.first()).toContainText('緊急の安全停止');
  await page.getByLabel('検索キーワード').fill('resume-match');
  await expect(results.first()).toHaveAttribute('href', /\/lane\/mqtt-design\/#/);
  await expect(results.first()).toContainText('resume-match');
  await results.first().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('main h1')).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(page.getByLabel('検索キーワード')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('changes theme and keeps all diagrams visible', async ({ page }) => {
  await page.goto('/lane/spec/');
  const diagramCount = await page.locator('[data-diagram-source]').count();
  expect(diagramCount).toBeGreaterThan(0);
  for (const figure of await page.locator('[data-diagram-source]').all()) {
    await figure.scrollIntoViewIfNeeded();
    await expect(figure.locator('svg')).toBeVisible({ timeout: 15_000 });
  }
  await expect(page.locator('.mermaid svg')).toHaveCount(diagramCount);
  await page.getByRole('button', { name: 'テーマを切り替え' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  for (const figure of await page.locator('[data-diagram-source]').all()) {
    await figure.scrollIntoViewIfNeeded();
    await expect(figure.locator('svg')).toBeVisible({ timeout: 15_000 });
  }
  await expect(page.locator('.mermaid svg')).toHaveCount(diagramCount);
});

for (const theme of ['light', 'dark'] as const) {
  test(`keeps diagram labels readable and fits printed pages in ${theme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    for (const path of ['/getting-started/', '/lane/spec/']) {
      await page.goto(path);
      const figure = page.locator('[data-diagram-source]').first();
      await figure.scrollIntoViewIfNeeded();
      await expect(figure).toHaveAttribute('data-diagram-state', 'ready');
      const labels = figure.locator('.node .label');
      expect(await labels.count()).toBeGreaterThan(0);
      const labelHeights = await labels.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().height),
      );
      expect(Math.min(...labelHeights)).toBeGreaterThanOrEqual(12);
      const clippedLabels = await labels.evaluateAll((nodes) =>
        nodes
          .filter((node) => {
            const label = node.getBoundingClientRect();
            const svg = node.closest('svg')!.getBoundingClientRect();
            return (
              label.left < svg.left - 1 ||
              label.right > svg.right + 1 ||
              label.top < svg.top - 1 ||
              label.bottom > svg.bottom + 1
            );
          })
          .map((node) => node.textContent),
      );
      expect(clippedLabels).toEqual([]);
      expect(await figure.locator('svg').evaluate((node) => node.getBoundingClientRect().width)).toBeLessThan(4000);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (await figure.evaluate((node) => node.scrollWidth > node.clientWidth)) {
        await figure.focus();
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => figure.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
      }
      await page.emulateMedia({ media: 'print' });
      expect(
        await figure.evaluate((node) => node.querySelector('svg')!.getBoundingClientRect().width <= node.clientWidth),
      ).toBe(true);
      await page.emulateMedia({ media: 'screen' });
    }
  });
}

test('uses the document index to group office procedures in the menu', async ({ page, isMobile }) => {
  await page.goto('/documents/');
  if (isMobile) await page.getByRole('button', { name: '文書メニューを開く' }).click();
  else
    await expect(
      page.getByRole('navigation', { name: '主なガイド' }).getByRole('link', { name: 'Node' }),
    ).toHaveAttribute('href', '/node/');
  const menu = page.getByRole('navigation', { name: '文書メニュー' });
  await expect(menu.getByRole('heading', { name: 'Node の導入と担当者登録' })).toBeVisible();
  const item = menu.getByRole('link', { name: 'Node の担当者登録と接続確認' });
  await expect(item).toHaveCount(1);
  await item.click();
  await expect(page).toHaveURL(/\/node\/enrollment\/$/);
  await expect(page.getByRole('navigation', { name: '前後の文書' }).getByRole('link').last()).toHaveAttribute(
    'href',
    '/node/authority/',
  );
});

test('provides a mobile menu and useful 404', async ({ page, isMobile }) => {
  await page.goto('/');
  if (isMobile) {
    await page.getByRole('button', { name: '文書メニューを開く' }).click();
    await page.getByRole('dialog').getByRole('link', { name: 'Lane 操作ガイド', exact: true }).click();
    await expect(page.locator('main h1')).toContainText('Lane 操作ガイド');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const response = await page.goto('/missing-document/');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible();
});

test('@a11y supports accessible reading and search', async ({ page }) => {
  await page.goto('/');
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: '文書を検索', exact: true }).click();
  await page.getByLabel('検索キーワード').fill('射座');
  await expect(page.getByRole('list', { name: '検索結果' }).getByRole('link').first()).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([]);
});

for (const [path, selector] of [
  ['/node/submissions/', '.hljs-name'],
  ['/node/enrollment/', '.hljs-variable'],
] as const) {
  test(`@a11y keeps example code readable on ${path} in both themes`, async ({ page }) => {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    const token = page.locator(`main pre ${selector}`).first();
    // Shell variables can start beyond the visible edge of a long command.
    await token.scrollIntoViewIfNeeded();
    await expect(token).toBeInViewport();
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveClass(new RegExp(theme));
      const scan = await new AxeBuilder({ page }).include('main pre').withRules(['color-contrast']).analyze();
      expect(scan.violations).toEqual([]);
    }
  });
}

test('@visual home page', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('main h1')).toBeVisible();
  await expect(page).toHaveScreenshot('home.png', { fullPage: true, animations: 'disabled' });
});

for (const path of ['/getting-started/', '/common/target-spec/', '/lane/spec/', '/lane/devices/disag/reddot/']) {
  test(`@a11y reads ${path}`, async ({ page }) => {
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('main h1').first()).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual(
      [],
    );
  });
}
test('serves metadata, assets and security headers', async ({ page, request }) => {
  const response = await page.goto('/getting-started/');
  expect(response?.headers()['x-content-type-options']).toBe('nosniff');
  expect(response?.headers()['content-security-policy']).toContain("object-src 'none'");
  expect(response?.headers()['x-powered-by']).toBeUndefined();
  expect(response?.headers()['strict-transport-security']).toBeUndefined();
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', /\/getting-started\/$/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\.png$/);
  expect(await page.locator('script[type="application/ld+json"]').count()).toBeGreaterThan(0);
  expect((await request.get('/api/health/')).status()).toBe(200);
  expect((await request.get('/search-index.json')).status()).toBe(200);
  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.status()).toBe(200);
  expect(await manifest.json()).toMatchObject({ description: expect.stringContaining('Saika Node') });
  expect((await request.get('/opengraph-image.png')).status()).toBe(200);
  const sitemaps = [...(await (await request.get('/robots.txt')).text()).matchAll(/^Sitemap: (.+)$/gm)];
  expect(sitemaps).not.toHaveLength(0);
  for (const [, url] of sitemaps)
    expect((await request.get(new URL(url!).pathname, { maxRedirects: 0 })).status()).toBe(200);
  const rss = await request.get('/rss.xml', { maxRedirects: 0 });
  expect(rss.status()).toBe(200);
  expect((await rss.text()).split('<item>')[0]).toContain('Saika Node');
  await expect(page).toHaveTitle('導入と接続 | Saika Docs');
  await expect(page.locator('link[rel=alternate][type="application/rss+xml"]')).toHaveAttribute('href', /\/rss\.xml$/);
});

test('keeps the printed chapters and their table of contents linked', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/print/');
  const book = page.locator('.print-book');
  await expect(book.locator('h1')).toHaveCount(1);
  const chapters = book.locator('[data-document-href]');
  await expect(chapters.first()).toHaveAttribute('data-document-href', '/');
  await expect(chapters.nth(1)).toHaveAttribute('data-document-href', '/getting-started/');
  expect(await chapters.count()).toBeGreaterThan(2);
  expect(
    await chapters.evaluateAll((sections) => sections.every((section) => section.querySelectorAll('h2').length === 1)),
  ).toBe(true);
  expect(
    await book.evaluate((node) => {
      const ids = [...node.querySelectorAll('[id]')].filter((el) => !el.closest('svg')).map((el) => el.id);
      const links = [...node.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
      return {
        duplicates: ids.length - new Set(ids).size,
        missing: links
          .filter((link) => !document.getElementById(decodeURIComponent(link.hash.slice(1))))
          .map((link) => link.hash),
      };
    }),
  ).toEqual({ duplicates: 0, missing: [] });
  const toc = book.locator(':scope > ol');
  await expect(toc).toHaveRole('list');
  await expect(toc).toHaveAccessibleName('目次');
  await expect(toc.getByRole('listitem')).toHaveCount(await chapters.count());
  await expect(chapters.first().getByRole('link', { name: '目次へ戻る' })).toHaveAttribute('href', '#book-contents');
  await expect(page.locator('link[rel=alternate][type="application/rss+xml"]')).toHaveAttribute('href', /\/rss\.xml$/);
  await toc.getByRole('link').last().click();
  await expect(chapters.last().locator('h2')).toBeInViewport();
});

test('renders the diagrams in distant chapters before printing', async ({ page }) => {
  await page.goto('/print/');
  const diagrams = page.locator('.print-book [data-diagram-source]');
  expect(await diagrams.count()).toBeGreaterThan(0);
  await page.locator('.print-book [data-diagram-state="loading"]').first().waitFor({ state: 'detached' });
  for (const diagram of await diagrams.all()) {
    await expect(diagram).toHaveAttribute('data-diagram-state', 'ready');
    await expect(diagram.locator('svg')).toBeVisible();
  }
});

test('lays out every chapter when printing the manual', async ({ page }) => {
  await page.goto('/print/');
  const chapters = page.locator('.print-book [data-document-href]');
  expect(await chapters.count()).toBeGreaterThan(2);
  await page.emulateMedia({ media: 'print' });
  expect(
    await chapters.evaluateAll((sections) =>
      sections.every(
        (section) => getComputedStyle(section).contentVisibility === 'visible' && section.clientHeight > 0,
      ),
    ),
  ).toBe(true);
});

test('keeps the documentation route within its JavaScript transfer budget', async ({ page }) => {
  let javascriptBytes = 0;
  page.on('response', async (response) => {
    if (response.request().resourceType() === 'script') javascriptBytes += (await response.body()).length;
  });
  await page.goto('/', { waitUntil: 'networkidle' });
  expect(javascriptBytes).toBeLessThan(1_500_000);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('@visual documentation in dark mode', async ({ page }) => {
  await page.goto('/getting-started/');
  await page.getByRole('button', { name: 'テーマを切り替え' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.locator('[data-diagram-source]').first().scrollIntoViewIfNeeded();
  await expect(page.locator('.mermaid svg')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page).toHaveScreenshot('manual-dark.png', { fullPage: true, animations: 'disabled' });
});
