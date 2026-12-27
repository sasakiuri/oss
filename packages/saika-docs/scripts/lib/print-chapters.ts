// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';

/** Chromium encodes UTF-8 fragments as PDF names, which readers may truncate at 127 bytes.
 * Keep the original anchors in the saved HTML, then shorten long names for PDF only. */
export async function compactPdfDestinations(page: Page): Promise<void> {
  await page.evaluate(() => {
    const aliases = new Map<string, string>();
    for (const link of document.querySelectorAll<HTMLAnchorElement>('.print-book a[href^="#"]')) {
      if (link.hash.length <= 128) continue;
      const id = decodeURIComponent(link.hash.slice(1));
      let alias = aliases.get(id);
      if (!alias) {
        const target = document.getElementById(id);
        if (!target) throw new Error(`Missing PDF destination: ${id}`);
        alias = `pdf-${aliases.size}`;
        aliases.set(id, alias);
        target.id = alias;
      }
      link.setAttribute('href', `#${alias}`);
    }
  });
}
