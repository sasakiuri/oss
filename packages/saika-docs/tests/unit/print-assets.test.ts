// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

import { embedStylesheet } from '../../scripts/lib/print-assets';

const server = { url: 'https://example.test/manual', headers: { Authorization: 'preview' } };
const href = server.url + '/css/main.css';

afterEach(() => vi.unstubAllGlobals());

it('embeds assets relative to the stylesheet and sends preview headers only to local assets', async () => {
  const source = [
    '@font-face { src: url("../font.woff2"); }',
    'p { background: url(https://images.test/paper.png); }',
    'b { background: url(data:image/png;base64,eA==); }',
  ];
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(source.join('\n')))
    .mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'font/woff2' } }))
    .mockResolvedValueOnce(new Response(new Uint8Array([0xff])));
  vi.stubGlobal('fetch', fetch);

  await expect(embedStylesheet(href, server)).resolves.toEqual(
    [
      '@font-face { src: url(data:font/woff2;base64,AQI=); }',
      'p { background: url(data:application/octet-stream;base64,/w==); }',
      source[2],
    ].join('\n'),
  );
  expect(fetch.mock.calls.map(([url, init]) => [url.toString(), init?.headers])).toEqual([
    [href, server.headers],
    [server.url + '/font.woff2', server.headers],
    ['https://images.test/paper.png', {}],
  ]);
});

it('distinguishes a missing stylesheet from a missing asset', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response('p { background: url(paper.png) }'))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetch);
  await expect(embedStylesheet(href, server)).rejects.toThrow('Stylesheet failed: 403');
  await expect(embedStylesheet(href, server)).rejects.toThrow('Font/asset failed: 404');
});
