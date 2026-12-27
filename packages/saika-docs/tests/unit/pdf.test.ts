// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';

const { launch, close, write } = vi.hoisted(() => ({ launch: vi.fn(), close: vi.fn(), write: vi.fn() }));
vi.mock('@playwright/test', () => ({ chromium: { launch } }));
vi.mock('../../scripts/server.mjs', () => ({
  startServer: async () => ({
    url: location.origin + '/manual',
    httpCredentials: { origin: location.origin, username: 'preview', password: 'fixture' },
    close,
  }),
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
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

it('uses a sandboxed browser with preview credentials scoped to the page origin', async () => {
  vi.stubEnv('PREVIEW_AUTH_PASSWORD', 'fixture');
  vi.stubEnv('AXIOM_TOKEN', 'unused');
  const newPage = vi.fn().mockRejectedValue(new Error('page failed'));
  launch.mockResolvedValueOnce({ newPage, close: vi.fn() });
  await expect(import('../../scripts/pdf')).rejects.toThrow('page failed');
  const options = launch.mock.calls[0]![0];
  expect(options.chromiumSandbox).toBe(true);
  expect(options.env).not.toHaveProperty('PREVIEW_AUTH_PASSWORD');
  expect(options.env).not.toHaveProperty('AXIOM_TOKEN');
  expect(newPage.mock.calls[0]![0].httpCredentials).toEqual({
    origin: location.origin,
    username: 'preview',
    password: 'fixture',
  });
  expect(newPage.mock.calls[0]![0]).not.toHaveProperty('extraHTTPHeaders');
});

it('only shortens long destinations for PDF, leaving HTML and diagrams intact', async () => {
  const prefix = '大会の手順'.repeat(4);
  document.body.innerHTML = `<main class="print-book">
    <button type="button">コピー</button><pre><code>sample</code></pre>
    <section id="chapter-0" data-document-href="/lane/"><h2 id="chapter-0-start">Lane</h2>
      <h3 id="chapter-0-${prefix}前">${prefix}前</h3><h3 id="chapter-0-${prefix}後">${prefix}後</h3>
      <a href="#chapter-0-${prefix}前">first</a><a href="#chapter-0-${prefix}後">last</a><a href="#chapter-0-${prefix}前">again</a>
      <svg><path id="shape" /><use href="#shape" /></svg>
      <a href="#chapter-0-start">heading</a>
      <a href="https://external.test/manual/lane/#start">external</a>
    </section></main>`;

  const book = document.querySelector('.print-book')!;
  const pdf = vi.fn();
  Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
  const page = {
    goto: vi.fn(),
    emulateMedia: vi.fn(),
    pdf,
    locator: () => ({ all: () => [], evaluateAll: () => [], evaluate: (run: (node: Element) => unknown) => run(book) }),
    evaluate: (run: (data: unknown) => unknown, data?: unknown) => run(data),
  };
  launch.mockResolvedValue({ newPage: () => page, close: vi.fn(), version: () => '' });
  await import('../../scripts/pdf');

  expect(book.querySelector('svg path')?.id).toBe('shape');
  expect(book.querySelector('svg use')?.getAttribute('href')).toBe('#shape');
  const links = [...book.querySelectorAll('section a')].map((a) => a.getAttribute('href'));
  expect(links).toEqual(['#pdf-0', '#pdf-1', '#pdf-0', '#chapter-0-start', 'https://external.test/manual/lane/#start']);
  for (const link of links.filter((value): value is string => value?.startsWith('#') === true))
    expect(document.getElementById(link.slice(1))).not.toBeNull();
  expect(document.getElementById('pdf-0')?.textContent).toBe(`${prefix}前`);
  expect(document.getElementById('pdf-1')?.textContent).toBe(`${prefix}後`);
  expect(write).toHaveBeenCalledWith(
    'dist/docs/saika-manual.html',
    expect.stringContaining(`id="chapter-0-${prefix}前"`),
  );
  expect(write).toHaveBeenCalledWith('dist/docs/saika-manual.html', expect.stringContaining("default-src 'none'"));
  const html = write.mock.calls.find(([path]) => path === 'dist/docs/saika-manual.html')?.[1] as string;
  const standalone = new DOMParser().parseFromString(html, 'text/html');
  expect(standalone.querySelector('meta[name="viewport"]')?.getAttribute('content')).toContain('width=device-width');
  expect(standalone.querySelector('pre code')?.textContent).toBe('sample');
  expect(standalone.querySelector('button')).toBeNull();
  expect(book.querySelector('button')).not.toBeNull();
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
