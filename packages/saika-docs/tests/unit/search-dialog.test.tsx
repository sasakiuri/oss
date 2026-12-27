// SPDX-License-Identifier: Apache-2.0
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SearchDialog } from '@/features/search/search-dialog';

const longText = '射座ごとに標的装置の接続と得点表示を確認します。'.repeat(10);
const documents = [
  { id: '/lane/', title: 'Lane 操作ガイド', section: '', text: longText },
  { id: '/director/#lane-assignment', title: 'Director', section: '射座割', text: '大会ごとに選手を割り当てます。' },
  { id: '/vista/', title: 'Vista', section: '', text: '観客モニタへ順位を表示します。' },
];
const fetch = vi.fn<typeof globalThis.fetch>();

function renderDialog() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SearchDialog />
    </QueryClientProvider>,
  );
}

async function searchSettings(total: number) {
  const user = userEvent.setup();
  fetch.mockResolvedValueOnce(
    Response.json(
      Array.from({ length: total }, (_, i) => ({
        id: `/settings/#${i}`,
        title: '設定',
        section: `接続 ${i}`,
        text: longText + ' 復旧の手順',
      })),
    ),
  );
  renderDialog();
  await user.click(screen.getByRole('button', { name: '文書を検索' }));
  const dialog = within(screen.getByRole('dialog'));
  const input = dialog.getByRole('searchbox');
  expect(input).toHaveFocus();
  await user.paste('設定 復旧');
  expect(await dialog.findByText(`${total} 件の検索結果（20 件を表示）`)).toBeInTheDocument();
  const matches = within(dialog.getByRole('list', { name: '検索結果' }));
  return { user, dialog, input, matches };
}

beforeEach(() => {
  // Next embeds `trailingSlash: true` from next.config.ts at build time; links keep the configured form.
  vi.stubEnv('__NEXT_TRAILING_SLASH', 'true');
  fetch.mockImplementation(() => Promise.resolve(Response.json(documents)));
  vi.stubGlobal('fetch', fetch);
});
afterEach(() => {
  fetch.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('document search', () => {
  it('loads the index when opened with Ctrl+K and links each match to its document', async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(fetch).not.toHaveBeenCalled();
    await user.keyboard('{Control>}k{/Control}');
    const dialog = screen.getByRole('dialog', { name: '文書を検索' });
    expect(await within(dialog).findByText('キーワードを入力してください。')).toBeInTheDocument();
    expect(fetch.mock.calls[0]?.[0]).toBe('/search-index.json');
    expect(within(dialog).getByRole('searchbox')).toHaveFocus();

    await user.type(within(dialog).getByRole('searchbox', { name: '検索キーワード' }), '射座');
    expect(await within(dialog).findByText('2 件の検索結果')).toBeInTheDocument();
    const links = within(within(dialog).getByRole('list', { name: '検索結果' })).getAllByRole('link');
    const lane = links.find((link) => link.getAttribute('href') === '/lane/');
    const director = links.find((link) => link.getAttribute('href') === '/director/#lane-assignment');
    expect(links).toHaveLength(2);
    // Each result shows its title, its section when present, and at most 160 characters of text.
    expect(lane?.querySelectorAll('p')).toHaveLength(1);
    expect(lane).toHaveTextContent('Lane 操作ガイド');
    expect(lane?.querySelector('p')?.textContent).toBe(longText.slice(0, 160));
    expect(director?.querySelectorAll('p')).toHaveLength(2);
    expect(director?.querySelector('p')).toHaveTextContent('射座割');

    // jsdom cannot navigate; the dialog must close as the link is followed.
    const blockNavigation = (event: MouseEvent) => event.preventDefault();
    window.addEventListener('click', blockNavigation);
    await user.click(director!);
    window.removeEventListener('click', blockNavigation);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the full hit count and focuses the first link in each new page', async () => {
    const { user, dialog, matches } = await searchSettings(43);
    const initial = matches.getAllByRole('link');
    expect(initial).toHaveLength(20);
    expect(initial[0]).toHaveTextContent('復旧の手順');

    await user.click(dialog.getByRole('button', { name: '次の 20 件を表示' }));
    const expanded = matches.getAllByRole('link');
    expect(expanded).toHaveLength(40);
    expect(expanded[20]).toHaveFocus();

    await user.click(dialog.getByRole('button', { name: '次の 3 件を表示' }));
    const all = matches.getAllByRole('link');
    expect(all).toHaveLength(43);
    expect(all[40]).toHaveFocus();
    expect(dialog.getByRole('status')).toHaveTextContent('43 件の検索結果');
    expect(dialog.queryByRole('button', { name: /次の/ })).not.toBeInTheDocument();
  });

  it('resets the result limit on a new query and removes links when nothing matches', async () => {
    const { user, dialog, input, matches } = await searchSettings(21);
    await user.click(dialog.getByRole('button', { name: '次の 1 件を表示' }));
    expect(matches.getAllByRole('link')).toHaveLength(21);

    await user.clear(input);
    await user.paste('接続');
    expect(await dialog.findByText('21 件の検索結果（20 件を表示）')).toBeInTheDocument();
    expect(matches.getAllByRole('link')).toHaveLength(20);
    await user.paste(' 該当なし');
    expect(await dialog.findByText(/見つかりませんでした/)).toHaveTextContent('空白で区切ってください');
    expect(matches.queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['unavailable', () => new Response('missing', { status: 404 })],
    ['duplicate document IDs', () => Response.json([...documents, documents[0]])],
  ] as const)('recovers on retry after a search index error (%s)', async (_reason, response) => {
    const user = userEvent.setup();
    fetch.mockResolvedValueOnce(response());
    renderDialog();
    await user.click(screen.getByRole('button', { name: '文書を検索' }));
    const dialog = screen.getByRole('dialog', { name: '文書を検索' });
    expect(await within(dialog).findByText('検索データを読み込めませんでした。')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '再試行' }));
    expect(await within(dialog).findByText('キーワードを入力してください。')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
