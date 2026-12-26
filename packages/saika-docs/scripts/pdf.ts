// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { rm, mkdir, readFile, writeFile } from 'node:fs/promises';

import { chromium } from '@playwright/test';

import { bookAnchors } from '../src/entities/document/book-anchors';

import { diagramAssetStem, sourceIdentity } from './lib/artifact.mjs';
import { readDocumentCatalog } from './lib/document-catalog';
import { startServer } from './server.mjs';

const server = await startServer(5182);
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  browser = await chromium.launch({
    args: process.env.PLAYWRIGHT_DISABLE_SOFTWARE_RASTERIZER === '1' ? ['--disable-software-rasterizer'] : [],
  });
  const output = 'dist/docs';
  await rm(output, { recursive: true, force: true });
  await mkdir(`${output}/diagrams`, { recursive: true });
  const page = await browser.newPage({
    httpCredentials: server.httpCredentials,
    viewport: { width: 1200, height: 900 },
  });
  await page.goto(`${server.url}/print/`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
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
  await page.emulateMedia({ media: 'print' });
  const diagrams = (
    await page.locator('[data-diagram-source]').evaluateAll((nodes) =>
      nodes.map((node) => ({
        source: node.getAttribute('data-diagram-source') ?? '',
        svg: node.querySelector('svg')?.outerHTML ?? '',
      })),
    )
  ).map((diagram) => ({ ...diagram, assetStem: diagramAssetStem(diagram.source) }));
  for (const [index, diagram] of diagrams.entries()) {
    if (!diagram.svg) throw new Error('A diagram did not render');
    await writeFile(`${output}/${diagram.assetStem}.svg`, diagram.svg);
    await page
      .locator('[data-diagram-source] svg')
      .nth(index)
      .screenshot({ path: `${output}/${diagram.assetStem}.png` });
  }
  // Chapters, heading IDs and internal links follow the anchors the Pandoc book uses.
  const anchors = bookAnchors((await readDocumentCatalog()).map((doc) => doc.href));
  const printed = await page.evaluate(() => ({
    sections: [...document.querySelectorAll<HTMLElement>('[data-document-href]')].map((section) => ({
      href: section.dataset.documentHref ?? '',
      ids: [...section.querySelectorAll('[id]')]
        .filter((element) => !element.closest('svg'))
        .map((element) => element.id),
    })),
    links: [...document.querySelectorAll<HTMLAnchorElement>('.print-book a[href]')].map((link) => ({
      href: link.href,
      chapter: link.getAttribute('href')?.startsWith('#')
        ? link.closest<HTMLElement>('[data-document-href]')?.dataset.documentHref
        : undefined,
    })),
  }));
  const { origin, pathname: base } = new URL(server.url);
  const prefix = base === '/' ? '' : base;
  const plan = {
    sections: printed.sections.map(({ href, ids }) => {
      const chapter = anchors.chapter(href);
      if (!chapter) throw new Error(`The printed document ${href} is not in the document catalog`);
      return { id: chapter, ids: ids.map((id) => anchors.heading(chapter, id)) };
    }),
    links: printed.links.map(({ href, chapter }) => {
      const url = new URL(href);
      if (chapter) return anchors.link(chapter, url.hash) ?? null;
      if (url.origin !== origin || !url.pathname.startsWith(prefix + '/')) return null;
      return anchors.link(url.pathname.slice(prefix.length), url.hash) ?? null;
    }),
  };
  await page.evaluate((book) => {
    const sections = [...document.querySelectorAll<HTMLElement>('[data-document-href]')];
    for (const [index, section] of sections.entries()) {
      const planned = book.sections[index]!;
      const elements = [...section.querySelectorAll('[id]')].filter((element) => !element.closest('svg'));
      section.id = planned.id;
      for (const [position, element] of elements.entries()) element.id = planned.ids[position]!;
    }
    for (const [index, link] of [...document.querySelectorAll<HTMLAnchorElement>('.print-book a[href]')].entries()) {
      const target = book.links[index];
      if (target) link.setAttribute('href', target);
    }
    const toc = document.createElement('ol');
    for (const section of sections) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `#${section.id}`;
      link.textContent = section.querySelector('h2')?.textContent ?? section.id;
      item.append(link);
      toc.append(item);
    }
    document.querySelector('.print-book')?.insertBefore(toc, sections[0]!);
  }, plan);
  // Embed CSS, fonts and diagrams so the HTML artifact has no server dependency.
  const css: string[] = [];
  for (const href of await page
    .locator('link[rel=stylesheet]')
    .evaluateAll((links) => links.map((link) => (link as HTMLLinkElement).href))) {
    const response = await fetch(href, { headers: server.headers });
    if (!response.ok) throw new Error(`Stylesheet failed: ${response.status}`);
    let source = await response.text();
    for (const match of [...source.matchAll(/url\(["']?([^\s)"']+)["']?\)/g)]) {
      const asset = match[1];
      if (!asset || asset.startsWith('data:')) continue;
      const url = new URL(asset, href);
      const result = await fetch(url, { headers: url.origin === new URL(server.url).origin ? server.headers : {} });
      if (!result.ok) throw new Error(`Font/asset failed: ${result.status}`);
      source = source.replace(
        match[0],
        `url(data:${result.headers.get('content-type') ?? 'application/octet-stream'};base64,${Buffer.from(await result.arrayBuffer()).toString('base64')})`,
      );
    }
    css.push(source);
  }
  // Freeze every rendered image to its selected bytes. Removing srcset prevents later network access.
  for (const image of await page.locator('.print-book img').all()) {
    const src = await image.evaluate((node) => (node as HTMLImageElement).currentSrc || (node as HTMLImageElement).src);
    if (!src || src.startsWith('data:')) continue;
    const response = await page.request.get(src);
    if (!response.ok()) throw new Error(`Image failed: ${response.status()}`);
    const data = `data:${response.headers()['content-type'] ?? 'application/octet-stream'};base64,${(await response.body()).toString('base64')}`;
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
  let book = await page.locator('.print-book').evaluate((node) => node.outerHTML);
  // WeasyPrint does not render SVG foreignObject labels. Reuse browser-rendered
  // PNGs in the standalone HTML while retaining vector diagrams in Chromium PDF.
  for (const diagram of diagrams) {
    const png = (await readFile(`${output}/${diagram.assetStem}.png`)).toString('base64');
    book = book.replace(diagram.svg, `<img alt="文書内の図" src="data:image/png;base64,${png}">`);
  }
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>Saika マニュアル</title><style>${css.join('\n')}</style></head><body>${book}</body></html>`;
  await writeFile(`${output}/saika-manual.html`, html);
  if (!process.argv.includes('--html'))
    await page.pdf({
      tagged: true,
      outline: true,
      path: `${output}/saika-manual.pdf`,
      format: 'A4',
      printBackground: true,
      margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="font-size:9px;text-align:center;width:100%"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
  const version = (JSON.parse(await readFile('package.json', 'utf8')) as { version: string }).version;
  await writeFile(
    `${output}/build.json`,
    JSON.stringify(
      {
        ...(await sourceIdentity()),
        version,
        dirty: Boolean(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()),
        browser: browser.version(),
        diagrams: diagrams.length,
      },
      null,
      2,
    ),
  );
  console.log(
    `Generated offline HTML${process.argv.includes('--html') ? '' : ' and PDF'} with ${diagrams.length} diagrams.`,
  );
} finally {
  try {
    await browser?.close();
  } finally {
    server.close();
  }
}
