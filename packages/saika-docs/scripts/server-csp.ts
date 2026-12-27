// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { JSDOM } from 'jsdom';

import { publicEnv, readServerEnv } from '../src/shared/config/env';
import { contentSecurityPolicy } from '../src/shared/config/security';

import { files } from './lib/artifact.mjs';
import { scriptHashes } from './lib/script-hashes';

// The HTTP policy is shared by every route. Add a second, stricter policy to
// each prerendered page without changing the markup React expects to hydrate.
function protect(html: string, scriptRule: string | undefined) {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  try {
    const { document } = dom.window;
    const first = document.head.firstElementChild;
    const location = first && dom.nodeLocation(first);
    if (
      !location ||
      !dom.nodeLocation(document.head) ||
      document.querySelector('meta[http-equiv="Content-Security-Policy" i]')
    )
      throw new Error('Expected an explicit HTML head without a previous page policy');
    const offset = first.matches('meta[charset]') ? location.endOffset : location.startOffset;
    const hashes = scriptHashes(document);
    const meta = document.createElement('meta');
    meta.httpEquiv = 'Content-Security-Policy';
    meta.content = scriptRule
      ? scriptRule.replace("'unsafe-inline'", hashes.join(' '))
      : contentSecurityPolicy(publicEnv, readServerEnv(), { scriptHashes: hashes });
    return html.slice(0, offset) + meta.outerHTML + html.slice(offset);
  } finally {
    dom.window.close();
  }
}

async function protectPages(directory: string, scriptRule?: string) {
  if ((await realpath(directory)) !== resolve(directory)) throw new Error('Unexpected linked page directory');
  const pages = (await files(directory)).filter((file) => file.endsWith('.html'));
  if (!pages.includes('index.html')) throw new Error('Missing prerendered home page');
  for (const name of pages) {
    const path = join(directory, name);
    await writeFile(path, protect(await readFile(path, 'utf8'), scriptRule));
  }
  console.log(`Added page-specific script policies to ${pages.length} HTML files in ${directory}.`);
}

const { config, relativeAppDir } = JSON.parse(await readFile('.next/required-server-files.json', 'utf8'));
if (config.output === 'export') {
  await protectPages('out');
} else {
  // Use the actual build-time header, including any optional analytics hosts.
  const manifest: { headers: { headers: { key: string; value: string }[] }[] } = JSON.parse(
    await readFile('.next/routes-manifest.json', 'utf8'),
  );
  const policies = manifest.headers.flatMap((rule) =>
    rule.headers.filter(({ key }) => key.toLowerCase() === 'content-security-policy'),
  );
  const scripts = policies[0]?.value
    .split(';')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('script-src '));
  const rule = scripts?.[0];
  if (
    policies.length !== 1 ||
    scripts?.length !== 1 ||
    rule?.split("'unsafe-inline'").length !== 2 ||
    rule.includes("'unsafe-eval'")
  )
    throw new Error('Expected the production script policy in the Next.js build');
  const pages = join('.next', 'server', 'app');
  await protectPages(pages, rule);
  if (config.output === 'standalone') {
    if (relativeAppDir !== join('packages', 'saika-docs')) throw new Error('Unexpected standalone application path');
    await protectPages(join('.next', 'standalone', relativeAppDir, pages), rule);
  }
}
