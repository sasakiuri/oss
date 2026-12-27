// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import {
  createSearchIndex,
  createSearchIndexAsync,
  searchExcerpt,
  searchManuals,
} from '@/features/search/search-index';

it('finds Japanese words inside unspaced text and English technical terms', () => {
  const index = createSearchIndex([
    { id: '/lane/', title: 'Lane 操作ガイド', section: '', text: '各射座番号に標的装置を接続します。' },
    { id: '/director/#mqtt', title: 'Director', section: 'MQTT 接続', text: '' },
  ]);
  expect(index.search('射座').map((result) => result.id)).toContain('/lane/');
  expect(index.search('mqtt').map((result) => result.id)).toContain('/director/#mqtt');
  expect(index.search('存在しない語彙')).toEqual([]);
});

it('keeps technical terms intact next to Japanese text and normalizes full-width queries', () => {
  const index = createSearchIndex([
    { id: '/connection/', title: '接続', section: '', text: '表示する IPv4アドレスを確認します。' },
    { id: '/rules/', title: '規則', section: '', text: '得点を確認します。' },
  ]);
  expect(index.search('ＩＰｖ４').map((result) => result.id)).toEqual(['/connection/']);
  expect(index.search('アドレス').map((result) => result.id)).toEqual(['/connection/']);
});

it('limits sibling scans at every level when indexing many different Japanese initials', () => {
  const characters = Array.from({ length: 1024 }, (_, offset) => String.fromCodePoint(0x4e00 + offset));
  const index = createSearchIndex(
    characters.map((character) => ({
      id: character,
      title: '',
      section: '',
      text: character + '座',
    })),
  );
  const branches = new Map<string, Set<string>>();
  for (const [term] of index.toJSON().index) {
    let prefix = '';
    for (const character of term) {
      const siblings = branches.get(prefix) ?? new Set<string>();
      siblings.add(character);
      branches.set(prefix, siblings);
      prefix += character;
    }
  }
  expect(Math.max(...Array.from(branches.values(), (siblings) => siblings.size))).toBeLessThanOrEqual(16);
  for (const character of [characters[0], characters[257], characters[1023]]) {
    expect(index.search(character + '座').map((result) => result.id)).toEqual([character]);
  }
  expect(index.search('4e00')).toEqual([]);
});

it('keeps single-character prefixes, exact matches and supplementary Han characters distinct', () => {
  const index = createSearchIndex(
    ['射座', '射撃', '射', '𠮷田', '𠮷野', '𠀀田', 'technical'].map((text) => ({
      id: text,
      title: '',
      section: '',
      text,
    })),
  );
  expect(index.search('射').map((result) => result.id)).toEqual(['射', '射撃', '射座']);
  expect(
    index
      .search('𠮷')
      .map((result) => result.id)
      .sort(),
  ).toEqual(['𠮷田', '𠮷野']);
  expect(index.search('𠮷田').map((result) => result.id)).toEqual(['𠮷田']);
  expect(index.search('techncal').map((result) => result.id)).toEqual(['technical']);
});

it('builds the same index across pauses and stops when a pending query is cancelled', async () => {
  const documents = [
    { id: '/lane/', title: '射座番号', section: '', text: '機器の設定' },
    { id: '/director/', title: 'Director', section: '接続', text: '射座の設定' },
  ];
  const controller = new AbortController();
  let time = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (time += 20));
  try {
    const index = await createSearchIndexAsync(documents, controller.signal);
    expect(index.toJSON()).toEqual(createSearchIndex(documents).toJSON());
    const pending = createSearchIndexAsync(documents, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  } finally {
    clock.mockRestore();
  }
});

describe('manual search relevance', () => {
  const index = createSearchIndex([
    { id: '/guide/', title: '射座の手順', section: '', text: '選手確認と再開。' },
    { id: '/guide/#setup', title: '射座の手順', section: '準備', text: '選手を登録します。' },
    { id: '/guide/#verify', title: '射座の手順', section: '選手確認', text: '再開は resume-match を使います。' },
    { id: '/guide/#resume', title: '射座の手順', section: '再開前の確認', text: 'Resume the match using CTRL+K.' },
    { id: '/office/', title: '受付', section: '', text: '選手確認を行います。127.0.0.1' },
  ]);
  const ids = (query: string) => searchManuals(index, query).map(({ id }) => id);

  it('requires every term, including Japanese bigrams and final characters', () => {
    expect(ids('選手確認')[0]).toBe('/guide/#verify');
    expect(ids('選手確認')).toHaveLength(3);
    expect(ids('再開　選手確認').sort()).toEqual(['/guide/', '/guide/#verify']);
    expect(ids('座　登録')).toEqual(['/guide/#setup']);
    expect(ids('付')).toEqual(['/office/']);
    expect(ids('選　確認　再開').sort()).toEqual(['/guide/', '/guide/#verify']);
    expect(ids('選手確認 未登録')).toEqual([]);
    expect(ids('  ')).toEqual([]);
  });

  it('requires consecutive Japanese bigrams within one field unless the query separates them', () => {
    const sample = createSearchIndex([
      { id: '/a/', title: '試射数の設定', section: '', text: '表示' },
      { id: '/b/', title: '試射', section: '', text: '射数を確認する' },
      { id: '/c/', title: '手順', section: '準備', text: '試射を始める前に射数を確認する' },
      { id: '/d/', title: '確認', section: '準備', text: '試射数の上限' },
    ]);
    const hits = (query: string) => searchManuals(sample, query).map(({ id }) => id);
    expect(hits('試射数')).toEqual(['/a/', '/d/']);
    expect(hits('試射　射数').sort()).toEqual(['/a/', '/b/', '/c/', '/d/']);
  });

  it('puts instructions before a changelog mention and still finds the release itself', () => {
    const sample = createSearchIndex([
      { id: '/changelog/#040', title: 'Changelog', section: '0.4.0', text: 'STOP / UNLOAD' },
      { id: '/lane/#stop', title: 'Lane', section: '停止', text: '「STOP」と「UNLOAD」を確認する' },
    ]);
    const hits = (query: string) => searchManuals(sample, query).map(({ id }) => id);
    expect(hits('STOP / UNLOAD')).toEqual(['/lane/#stop', '/changelog/#040']);
    expect(hits('0.4.0')).toEqual(['/changelog/#040']);
    expect(hits('Changelog STOP')).toEqual(['/changelog/#040']);
  });

  it('matches complete commands, addresses and shortcuts across case and width variants', () => {
    expect(ids('ＲＥＳＵＭＥ－ＭＡＴＣＨ')).toEqual(['/guide/#verify']);
    expect(ids('Resume match').sort()).toEqual(['/guide/#resume', '/guide/#verify']);
    expect(ids('Ctrl+K')).toEqual(['/guide/#resume']);
    expect(ids('127.0.0.1')).toEqual(['/office/']);
    expect(ids('127.1.0.0')).toEqual([]);
  });

  it('puts a guide and section matching every term ahead of an example in the body', () => {
    const sample = createSearchIndex([
      { id: '/', title: '検索方法', section: '', text: 'Director バックアップ' },
      { id: '/manual/#copy', title: 'Director 操作ガイド', section: 'バックアップを作る', text: '作成手順' },
      { id: '/manual/#restore', title: '操作ガイド', section: 'Director のバックアップと復元', text: '復元手順' },
    ]);
    for (const query of ['Director バックアップ', 'バックアップ　Ｄｉｒｅｃｔｏｒ']) {
      expect(searchManuals(sample, query).map((result) => result.id)).toEqual([
        '/manual/#restore',
        '/manual/#copy',
        '/',
      ]);
    }
  });

  it('keeps relevance order within each group and returns only the original document fields', () => {
    const sections = [
      { id: '/body/', title: 'Overview', section: '', text: 'Lane setup' },
      { id: '/other/', title: 'Other', section: 'Advanced Lane setup', text: '' },
      { id: '/first/', title: 'Guide', section: 'Lane setup', text: '' },
      { id: '/next/', title: 'Guide', section: 'Lane setup guide', text: '' },
      { id: '/second/', title: 'Lane', section: 'Lane setup', text: 'Lane' },
    ];
    const sample = createSearchIndex(sections);
    const tied = sample.search('lane setup').filter(({ section }) => section === 'Lane setup');
    const expected = tied.map((hit) => sections.find(({ id }) => id === hit.id));
    expect(searchManuals(sample, '　ＬＡＮＥ  \nSetup ')).toEqual([...expected, sections[3], sections[1], sections[0]]);
  });

  it('requires a bracketed IPv6 address to occur intact in a single field', () => {
    const sample = createSearchIndex([
      { id: '/local/', title: '接続', section: '', text: 'http://[::1]:8888/' },
      { id: '/other/', title: '接続', section: '', text: 'http://[2001:db8::1]:8888/' },
    ]);
    expect(searchManuals(sample, '［：：１］').map(({ id }) => id)).toEqual(['/local/']);
  });

  it('lists each title-only match once and ranks headings above body text', () => {
    expect(ids('射座の手順')).toEqual(['/guide/']);
    expect(ids('射座 手順')).toEqual(['/guide/']);
    expect(ids('射座')).toEqual(['/guide/']);
    expect(ids('確認').slice(0, 2).sort()).toEqual(['/guide/#resume', '/guide/#verify']);
    expect(ids('再開')[0]).toBe('/guide/#resume');
  });
});

it('places snippets around a phrase or the most specific matching term and keeps whole characters', () => {
  expect(searchExcerpt('点数\n  検査', '検査')).toBe('点数 検査');
  const before = '𠮷'.repeat(230);
  const text = before + ' ＭＱＴＴ 接続を確認。' + before;
  const snippet = searchExcerpt(text, 'mqtt 接続');
  expect(snippet).toContain('ＭＱＴＴ 接続');
  expect(Array.from(snippet)).toHaveLength(160);
  expect(snippet).not.toMatch(/[\ud800-\udfff]/u);
  expect(searchExcerpt(before + ' 固有の説明 ', '台帳 固有の説明')).toContain('固有の説明');
  expect(searchExcerpt(before, 'なし')).toBe('𠮷'.repeat(160));
});

it.each([
  ['NFKC expansion', '㍿'.repeat(60), 'か\u3099'.repeat(180)],
  ['combining marks', 'か\u3099'.repeat(180), '㍿'.repeat(60)],
  ['case conversion', 'İ'.repeat(180), '後'.repeat(180)],
])('finds the original excerpt after a change in prefix length from %s', (_, before, after) => {
  const context = '𠮷'.repeat(14);
  const snippet = searchExcerpt(before + context + 'ＭＱＴＴ 接続' + after + '後'.repeat(160), 'mqtt 接続');
  expect(snippet.startsWith('…' + context + 'ＭＱＴＴ 接続')).toBe(true);
  expect(Array.from(snippet)).toHaveLength(160);
});
