// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { docsRoot, documentHref, repositoryFileUrl, resolveDocLink, siteLinkUrl } from '@/entities/document/links';
import { createNavigation } from '@/entities/document/navigation';
import { parseDocument } from '@/entities/document/parse';
import {
  createSearchIndex,
  createSearchIndexAsync,
  searchExcerpt,
  searchManuals,
} from '@/features/search/search-index';

describe('document URLs', () => {
  it('keeps README and INDEX distinct on case-insensitive hosts', () => {
    expect(documentHref('README.md')).toBe('/');
    expect(documentHref('INDEX.md')).toBe('/documents/');
    expect(documentHref('lane/devices/kohto/mt201/README.md')).toBe('/lane/devices/kohto/mt201/');
  });
  it('resolves nested Markdown links and preserves queries and Japanese fragments', () => {
    expect(
      resolveDocLink('../../../../common/TARGET_SPEC.md?view=full#標的', 'lane/devices/kohto/mt201/README.md'),
    ).toBe('/common/target-spec/?view=full#標的');
    expect(resolveDocLink('../README.md', 'lane/README.md')).toBe('/');
  });
  it('sends repository files, directories, and licenses to the selected GitHub ref', () => {
    expect(resolveDocLink('../../saika-lane/README.md#supported-devices', 'lane/README.md', 'v0.3.0')).toBe(
      'https://github.com/sasakiuri/oss/blob/v0.3.0/packages/saika-lane/README.md#supported-devices',
    );
    expect(resolveDocLink('../saika-director/', 'README.md', 'feature/docs')).toBe(
      'https://github.com/sasakiuri/oss/tree/feature%2Fdocs/packages/saika-director',
    );
    expect(resolveDocLink('../LICENSE', 'lane/README.md')).toBe(
      'https://github.com/sasakiuri/oss/blob/1.x/packages/saika-docs/LICENSE',
    );
  });
  it('preserves safe external links, fragments, and local assets', () => {
    for (const href of [
      'https://example.com/README.md',
      'mailto:docs@example.com',
      '#接続構成',
      '/getting-started/',
      './diagram.svg',
    ])
      expect(resolveDocLink(href, 'README.md')).toBe(href);
  });
  it('links each document to its Markdown source at the selected ref', () => {
    expect(repositoryFileUrl(`${docsRoot}/lane/README.md`, 'release/1.x')).toBe(
      'https://github.com/sasakiuri/oss/blob/release%2F1.x/packages/saika-docs/lane/README.md',
    );
  });
  it('resolves site links against the linking document and leaves other links alone', () => {
    const page = siteLinkUrl('/common/target-spec/#標的', '/lane/');
    expect(page?.pathname).toBe('/common/target-spec/');
    expect(decodeURIComponent(page?.hash ?? '')).toBe('#標的');
    const section = siteLinkUrl('#1-接続', '/lane/devices/');
    expect(section?.pathname).toBe('/lane/devices/');
    expect(decodeURIComponent(section?.hash ?? '')).toBe('#1-接続');
    expect(siteLinkUrl('https://github.com/sasakiuri/oss/blob/1.x/LICENSE', '/')).toBeUndefined();
    expect(siteLinkUrl('mailto:docs@example.com', '/')).toBeUndefined();
  });
});

describe('Markdown catalog', () => {
  it('identifies a generated changelog by name, package and version without rewriting its anchors', () => {
    const source = '# @sasakiuri/saika-docs\n\n## 0.4.3\n\n- Keep links in diagrams.';
    const { record } = parseDocument('CHANGELOG.md', source);
    expect(record.markdown).toBe(source);
    expect(record.headings.map(({ id }) => id)).toEqual(['sasakiurisaika-docs', '043']);
    expect(record.description).toContain('変更点');
    const index = createSearchIndex(record.searchSections);
    for (const query of ['変更履歴', 'Saika Docs の変更履歴', 'Changelog', '@sasakiuri/saika-docs']) {
      expect(searchManuals(index, query).map(({ id }) => id)).toEqual(['/changelog/']);
    }
    expect(searchManuals(index, '0.4.3')[0]?.id).toBe('/changelog/#043');
  });

  it('extracts headings with GitHub-compatible Japanese and duplicate anchors', () => {
    const { record: doc } = parseDocument('TEST.md', '# タイトル\n\n本文です。\n\n## 1. 接続\n\n### 重複\n\n### 重複');
    expect(doc.title).toBe('タイトル');
    expect(doc.description).toBe('本文です。');
    expect(doc.headings.map((heading) => heading.id)).toEqual(['タイトル', '1-接続', '重複', '重複-1']);
  });
  it('validates frontmatter and keeps it out of the document', () => {
    const { record: doc } = parseDocument('TEST.md', '---\ntitle: 案内\ndescription: 操作説明\n---\n\n## 手順');
    expect(doc.title).toBe('案内');
    expect(doc.description).toBe('操作説明');
    expect(doc.markdown).not.toContain('description:');
    expect(() => parseDocument('TEST.md', '---\ntitle: 42\n---\n本文')).toThrow();
  });
  it('rejects malformed YAML again when the same file is read on a later scan', () => {
    const invalid = '---\ntitle: [invalid\n---\n\nParagraph';
    const read = () => parseDocument('INVALID.md', invalid);
    expect(read).toThrow();
    expect(read).toThrow();
  });
  it('links body matches to the exact section, without duplicating titles or indexing diagram source', () => {
    const { record } = parseDocument(
      'director/OPERATIONS.md',
      [
        '# 運用ガイド',
        '冒頭',
        '## 確認',
        '| 表示 | 操作 |',
        '| --- | --- |',
        '| Offline | Reconnect |',
        '## 確認',
        '> - [受付番号](#確認)を照合する。',
        '',
        '```sh',
        'node archive.mjs verify',
        '```',
        '```mermaid',
        'flowchart TD',
        '```',
        '<!-- private -->',
      ].join('\n'),
    );
    expect(record.searchSections.map(({ text }) => text)).toEqual([
      '冒頭',
      '表示\n操作\nOffline\nReconnect',
      '受付番号を照合する。\nnode archive.mjs verify',
    ]);
    const index = createSearchIndex(record.searchSections);
    expect(index.search('offline').map(({ id }) => id)).toEqual(['/director/operations/#確認']);
    expect(index.search('受付番号')[0]?.id).toBe('/director/operations/#確認-1');
    expect(index.search('verify')[0]?.id).toBe('/director/operations/#確認-1');
  });
  it('supports documents without a title and extracts reference-style links', () => {
    const { record: doc, links } = parseDocument('TEST.md', '[手順][guide]\n\n[guide]: ./GETTING_STARTED.md');
    expect(doc.title).toBe('TEST.md');
    expect(links).toEqual(['/getting-started/']);
    expect(parseDocument('EMPTY.md', '').record.description).toBe('');
  });
  it('finds the previous and next documents in navigation order', () => {
    const documents = ['README.md', 'GETTING_STARTED.md', 'admin/BACKUP.md', 'NOTICE.md'].map(
      (path) => parseDocument(path, `# ${path}`).record,
    );
    const { adjacentDocuments } = createNavigation(documents);
    const adjacent = (href: string) => {
      const { previous, next } = adjacentDocuments(href);
      return [previous?.title, next?.title];
    };
    expect(adjacent('/')).toEqual([undefined, 'GETTING_STARTED.md']);
    expect(adjacent('/getting-started/')).toEqual(['README.md', 'admin/BACKUP.md']);
    expect(adjacent('/admin/backup/')).toEqual(['GETTING_STARTED.md', 'NOTICE.md']);
    expect(adjacent('/notice/')).toEqual(['admin/BACKUP.md', undefined]);
    expect(adjacent('/unknown/')).toEqual([undefined, undefined]);
  });
  it('uses the manual index order, ignores repeated and off-site links and keeps unlisted guides reachable', () => {
    const catalog = parseDocument(
      'INDEX.md',
      [
        '# 文書一覧',
        '## 受付',
        '- [登録](./node/ENROLLMENT.md)',
        '- [担当者](./node/ENROLLMENT.md#概要)',
        '- [新規](./node/README.md)',
        '- [仕様](../saika-protocol/README.md)',
        '### 成績',
        '- [手順](./node/RESULTS.md)',
        '- [同じ登録](./node/ENROLLMENT.md)',
      ].join('\n'),
    ).record;
    const records = ['node/RESULTS.md', 'node/ENROLLMENT.md', 'node/README.md', 'admin/LOG.md'].map(
      (file) => parseDocument(file, '# 概要').record,
    );
    const { groups, ordered, adjacentDocuments } = createNavigation([...records, catalog]);
    expect(groups.map(({ title }) => title)).toEqual(['操作マニュアル', '受付', '成績', '管理・技術資料']);
    expect(groups[1]?.items).toEqual([{ href: '/node/enrollment/', title: '登録' }]);
    expect(ordered.map(({ href }) => href)).toEqual([
      '/documents/',
      '/node/',
      '/node/enrollment/',
      '/node/results/',
      '/admin/log/',
    ]);
    expect(adjacentDocuments('/node/enrollment/')).toEqual({ previous: records[2], next: records[0] });
  });

  it('lists the Vista guide once alongside the other applications', () => {
    const vista = parseDocument('vista/REQUIREMENTS.md', '# Saika Vista').record;
    const { groups } = createNavigation([vista]);
    expect(groups[0]?.items).toContainEqual({ href: vista.href, title: 'Vista の設定と表示' });
    expect(groups.flatMap((group) => group.items).filter((item) => item.href === vista.href)).toHaveLength(1);
  });
});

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

it('limits the number of root branches when indexing a large Japanese vocabulary', () => {
  const characters = Array.from({ length: 1024 }, (_, offset) => String.fromCodePoint(0x4e00 + offset));
  const index = createSearchIndex(
    characters.map((character) => ({
      id: character,
      title: '',
      section: '',
      text: character + '座',
    })),
  );
  const roots = new Set(index.toJSON().index.map(([term]) => term[0]));
  expect(roots.size).toBeLessThanOrEqual(16);
  for (const character of [characters[0], characters[257], characters[1023]]) {
    expect(index.search(character + '座').map((result) => result.id)).toEqual([character]);
  }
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
