// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';

import { bookAnchors } from '../../src/entities/document/book-anchors';

/** Resolve the rendered chapters against the same catalog and anchor rules as the Pandoc book. */
export async function linkPrintedChapters(page: Page, serverUrl: string, hrefs: readonly string[]): Promise<void> {
  const anchors = bookAnchors(hrefs);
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
  const { origin, pathname: base } = new URL(serverUrl);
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
}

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
