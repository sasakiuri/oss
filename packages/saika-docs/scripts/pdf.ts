// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { rm, mkdir, readFile, writeFile } from 'node:fs/promises';

import { chromium } from '@playwright/test';

import { sourceIdentity } from './lib/artifact.mjs';
import { readDocumentCatalog } from './lib/document-catalog';
import { offlineBookHtml, saveDiagrams, waitForDiagrams } from './lib/print-assets';
import { compactPdfDestinations, linkPrintedChapters } from './lib/print-chapters';
import { startServer } from './server.mjs';

const htmlOnly = process.argv.includes('--html');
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
  await waitForDiagrams(page);
  await page.emulateMedia({ media: 'print' });
  const diagrams = await saveDiagrams(page, output);
  const documents = await readDocumentCatalog();
  await linkPrintedChapters(
    page,
    server.url,
    documents.map((doc) => doc.href),
  );

  const html = await offlineBookHtml(page, server, output, diagrams);
  await writeFile(`${output}/saika-manual.html`, html);
  if (!htmlOnly) {
    await compactPdfDestinations(page);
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
  }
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
  console.log(`Generated offline HTML${htmlOnly ? '' : ' and PDF'} with ${diagrams.length} diagrams.`);
} finally {
  try {
    await browser?.close();
  } finally {
    server.close();
  }
}
