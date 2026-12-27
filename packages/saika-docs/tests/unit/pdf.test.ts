// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';

const { launch, close, write } = vi.hoisted(() => ({ launch: vi.fn(), close: vi.fn(), write: vi.fn() }));
vi.mock('@playwright/test', () => ({ chromium: { launch } }));
vi.mock('../../scripts/server.mjs', () => ({ startServer: async () => ({ url: location.origin + '/manual', close }) }));
vi.mock('../../scripts/lib/document-catalog', () => ({
  readDocumentCatalog: async () => [{ href: '/lane/' }, { href: '/director/' }],
}));
vi.mock('../../scripts/lib/artifact.mjs', () => ({ sourceIdentity: async () => ({}) }));
vi.mock('node:fs/promises', () => ({
  rm: vi.fn(),
  mkdir: vi.fn(),
  writeFile: write,
  readFile: async () => '{"version":"1"}',
}));
vi.mock('node:child_process', () => ({ execFileSync: () => '' }));

afterEach(() => {
  Reflect.deleteProperty(document, 'fonts');
  document.body.replaceChildren();
  vi.resetModules();
  vi.clearAllMocks();
});

it('keeps heading links and footnotes in their own chapter in HTML and PDF', async () => {
  const prefix = '大会の手順'.repeat(4);
  document.body.innerHTML = `<main class="print-book">
    <section data-document-href="/lane/"><h2 id="start">Lane</h2>
      <h3 id="${prefix}前">${prefix}前</h3><h3 id="${prefix}後">${prefix}後</h3>
      <a href="#${prefix}前">first</a><a href="#${prefix}後">last</a><a href="#${prefix}前">again</a>
      <svg><path id="shape" /><use href="#shape" /></svg>
      <a href="#start">heading</a><a href="/manual/director/#start">other</a>
      <a href="https://external.test/manual/lane/#start">external</a>
      <a href="/manuals/lane/#start">outside</a></section>
    <section data-document-href="/director/"><h2 id="start">Director</h2>
      <a href="#start">heading</a><a id="fnref" href="#fn">note</a><a id="fn" href="#fnref">back</a>
    </section></main>`;
  const book = document.querySelector('.print-book')!;
  const pdf = vi.fn();
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
  const page = {
    goto: vi.fn(),
    emulateMedia: vi.fn(),
    pdf,
    locator: () => ({ all: () => [], evaluateAll: () => [], evaluate: () => book.outerHTML }),
    evaluate: (run: (data: unknown) => unknown, data?: unknown) => run(data),
  };
  launch.mockResolvedValue({ newPage: () => page, close: vi.fn(), version: () => '' });
  await import('../../scripts/pdf');
  expect(
    [...book.querySelectorAll('ol > li > a')].map((link) => [link.textContent, link.getAttribute('href')]),
  ).toEqual([
    ['Lane', '#chapter-0'],
    ['Director', '#chapter-1'],
  ]);
  expect(book.querySelector('svg path')?.id).toBe('shape');
  expect(book.querySelector('svg use')?.getAttribute('href')).toBe('#shape');
  const links = [...book.querySelectorAll('section a')].map((a) => a.getAttribute('href'));
  expect(links).toEqual([
    '#pdf-0',
    '#pdf-1',
    '#pdf-0',
    '#chapter-0-start',
    '#chapter-1-start',
    'https://external.test/manual/lane/#start',
    '/manuals/lane/#start',
    '#chapter-1-start',
    '#chapter-1-fn',
    '#chapter-1-fnref',
  ]);
  for (const link of links.filter((value): value is string => value?.startsWith('#') === true))
    expect(document.getElementById(link.slice(1))).not.toBeNull();
  expect(document.getElementById('pdf-0')?.textContent).toBe(`${prefix}前`);
  expect(document.getElementById('pdf-1')?.textContent).toBe(`${prefix}後`);
  expect(write).toHaveBeenCalledWith(
    'dist/docs/saika-manual.html',
    expect.stringContaining(`id="chapter-0-${prefix}前"`),
  );
  expect(write).toHaveBeenCalledWith('dist/docs/saika-manual.html', expect.stringContaining("default-src 'none'"));
  expect(pdf).toHaveBeenCalledOnce();
});

it('stops the preview server if Chromium cannot launch', async () => {
  launch.mockRejectedValueOnce(new Error('launch failed'));
  await expect(import('../../scripts/pdf')).rejects.toThrow('launch failed');
  expect(close).toHaveBeenCalledOnce();
});

it('stops the preview server even when closing Chromium fails', async () => {
  launch.mockResolvedValueOnce({
    newPage: async () => {
      throw new Error('page failed');
    },
    close: async () => {
      throw new Error('close failed');
    },
  });
  await expect(import('../../scripts/pdf')).rejects.toThrow('close failed');
  expect(close).toHaveBeenCalledOnce();
});
