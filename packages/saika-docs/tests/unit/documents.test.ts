// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { docsRoot, documentHref, repositoryFileUrl, resolveDocLink, siteLinkUrl } from '@/entities/document/links';
import { createNavigation } from '@/entities/document/navigation';
import { parseDocument } from '@/entities/document/parse';
import { createSearchIndex, searchManuals } from '@/features/search/search-index';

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
  it('normalizes a YAML publication date and accepts a quoted update on the same day', () => {
    const read = (updated: string) =>
      parseDocument('GUIDE.md', `---\npublished: 2024-02-29\nupdated: "${updated}"\n---\n# Guide`).record;
    expect(read('2024-02-29')).toMatchObject({ published: '2024-02-29', updated: '2024-02-29' });
    expect(() => read('2024-02-28')).toThrow(/updated must not precede published/);
    expect(() => read('2024-02-30')).toThrow();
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
  it('indexes headings under an explicit title and keeps only document links in the manual index', () => {
    const { record, links } = parseDocument(
      'INDEX.md',
      [
        '---',
        'title: Manual',
        '---',
        '# Outline',
        'First section.',
        '## [Guides](README.md)',
        '[Start](guide/START.md) and [details](guide/START.md#setup)',
        '### Guides',
        '[Contact][contact]',
        '',
        '[contact]: HELP.md',
      ].join('\n'),
    );
    expect(record.contents).toEqual([
      {
        title: 'Guides',
        items: [
          { href: '/', title: 'Guides' },
          { href: '/guide/start/', title: 'Start' },
        ],
      },
      { title: 'Guides', items: [] },
    ]);
    expect(links).toEqual(['/', '/guide/start/', '/guide/start/#setup', '/help/']);
    expect(record.searchSections.map(({ id, section }) => [id, section])).toEqual([
      ['/documents/', ''],
      ['/documents/#outline', 'Outline'],
      ['/documents/#guides', 'Guides'],
      ['/documents/#guides-1', 'Guides'],
    ]);
    expect(record.searchSections[1]).toMatchObject({ title: 'Manual', text: 'First section.' });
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
