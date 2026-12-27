// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from 'node:fs/promises';

import type { Page } from '@playwright/test';

import type { DocsServer } from '../server.mjs';

import { diagramAssetStem } from './artifact.mjs';

type AssetServer = Pick<DocsServer, 'url' | 'headers'>;
type Diagram = { svg: string; assetStem: string };

/** Let lazy diagrams finish under screen media before taking their print layout. */
export async function waitForDiagrams(page: Page): Promise<void> {
  for (const [index, figure] of (await page.locator('[data-diagram-source]').all()).entries()) {
    await figure.scrollIntoViewIfNeeded();
    // Rendering can replace the figure with a fallback. Follow its position through that change.
    await page.waitForFunction(
      (position) => {
        const diagram = document.querySelectorAll('[data-diagram-source]')[position];
        const state = diagram?.getAttribute('data-diagram-state');
        if (state === 'error') throw new Error(`Diagram ${position + 1} did not render`);
        return state === 'ready' && !!diagram?.querySelector('svg');
      },
      index,
      { timeout: 60_000 },
    );
  }
}

/** The HTML and Pandoc books use raster images. Chromium's PDF keeps the SVGs. */
export async function saveDiagrams(page: Page, output: string): Promise<Diagram[]> {
  const diagrams = (
    await page.locator('[data-diagram-source]').evaluateAll((nodes) =>
      nodes.map((node) => ({
        source: node.getAttribute('data-diagram-source') ?? '',
        svg: node.querySelector('svg')?.outerHTML ?? '',
      })),
    )
  ).map((diagram) => ({ svg: diagram.svg, assetStem: diagramAssetStem(diagram.source) }));
  for (const [index, diagram] of diagrams.entries()) {
    if (!diagram.svg) throw new Error('A diagram did not render');
    await writeFile(`${output}/${diagram.assetStem}.svg`, diagram.svg);
    await page
      .locator('[data-diagram-source] svg')
      .nth(index)
      .screenshot({ path: `${output}/${diagram.assetStem}.png` });
  }
  return diagrams;
}

function dataUrl(contentType: string | undefined | null, bytes: Buffer): string {
  return `data:${contentType ?? 'application/octet-stream'};base64,${bytes.toString('base64')}`;
}

/** Resolve relative font and image URLs from the stylesheet that contains them. */
export async function embedStylesheet(href: string, server: AssetServer): Promise<string> {
  const response = await fetch(href, { headers: server.headers });
  if (!response.ok) throw new Error(`Stylesheet failed: ${response.status}`);
  let source = await response.text();
  for (const match of [...source.matchAll(/url\(["']?([^\s)"']+)["']?\)/g)]) {
    const asset = match[1];
    if (!asset || asset.startsWith('data:')) continue;
    const url = new URL(asset, href);
    const result = await fetch(url, { headers: url.origin === new URL(server.url).origin ? server.headers : {} });
    if (!result.ok) throw new Error(`Font/asset failed: ${result.status}`);
    const data = dataUrl(result.headers.get('content-type'), Buffer.from(await result.arrayBuffer()));
    source = source.replace(match[0], `url(${data})`);
  }
  return source;
}

async function embedImages(page: Page): Promise<void> {
  // Freeze every rendered image to its selected bytes. Removing srcset prevents later network access.
  for (const image of await page.locator('.print-book img').all()) {
    const src = await image.evaluate((node) => (node as HTMLImageElement).currentSrc || (node as HTMLImageElement).src);
    if (!src || src.startsWith('data:')) continue;
    const response = await page.request.get(src);
    if (!response.ok()) throw new Error(`Image failed: ${response.status()}`);
    const data = dataUrl(response.headers()['content-type'], await response.body());
    await image.evaluate((node, value) => {
      node.setAttribute('src', value);
      node.removeAttribute('srcset');
      node.removeAttribute('loading');
      node
        .closest('picture')
        ?.querySelectorAll('source')
        .forEach((source) => source.remove());
    }, data);
  }
}

/** Freeze the browser's selected assets before serializing the offline copy. */
export async function offlineBookHtml(
  page: Page,
  server: AssetServer,
  output: string,
  diagrams: readonly Diagram[],
): Promise<string> {
  const css: string[] = [];
  for (const href of await page
    .locator('link[rel=stylesheet]')
    .evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href))) {
    css.push(await embedStylesheet(href, server));
  }
  await embedImages(page);
  let book = await page.locator('.print-book').evaluate((node) => node.outerHTML);
  // WeasyPrint does not render SVG foreignObject labels. Reuse browser-rendered
  // PNGs in the standalone HTML while retaining vector diagrams in Chromium PDF.
  for (const diagram of diagrams) {
    const png = (await readFile(`${output}/${diagram.assetStem}.png`)).toString('base64');
    book = book.replace(diagram.svg, `<img alt="文書内の図" src="data:image/png;base64,${png}">`);
  }
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>Saika マニュアル</title><style>${css.join('\n')}</style></head><body>${book}</body></html>`;
}
