// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { bookAnchors } from '@/entities/document/book-anchors';
import { parseDocument } from '@/entities/document/parse';
import { DocumentMarkdown } from '@/features/reading/markdown';
import { Button } from '@/shared/ui/button';
import { Dialog } from '@/shared/ui/dialog';

describe('Markdown renderer', () => {
  it('nests book headings below a single title while retaining chapter link targets', () => {
    const { record } = parseDocument('lane/README.md', '# 射座\n\n## 接続\n\n[再確認](#接続)\n\n###### 項目');
    const html = renderToStaticMarkup(<DocumentMarkdown document={record} book={bookAnchors([record.href])} />);
    expect(html).toContain('<h2 id="chapter-0-射座">射座</h2>');
    expect(html).toContain('<h3 id="chapter-0-接続">接続</h3>');
    expect(html).toContain('<h6 id="chapter-0-項目">項目</h6>');
    const page = new DOMParser().parseFromString(html, 'text/html');
    const target = decodeURIComponent(page.querySelector('a')!.hash.slice(1));
    expect(page.getElementById(target)).toBe(page.querySelector('h3'));
    expect(html).not.toContain('heading-anchor');
    expect(html).not.toContain('<h1');
  });
  it('scopes links to the right chapter even when headings and footnotes repeat', () => {
    const body = '# Start\n\n[同じ章](#start)\n\n注記[^1]\n\n[^1]: 手順を確認';
    const lane = parseDocument(
      'lane/README.md',
      body +
        '\n\n[他の章](../director/README.md#start)\n\n[外部](https://example.org/director/#start)\n\n[対象外](/other)',
    ).record;
    const director = parseDocument('director/README.md', body).record;
    const records = [lane, director];
    const book = bookAnchors(records.map(({ href }) => href));
    const html = records
      .map((record) => renderToStaticMarkup(<DocumentMarkdown document={record} book={book} />))
      .join('');
    const page = new DOMParser().parseFromString(html, 'text/html');
    const links = [...page.querySelectorAll('a')];
    expect(links.filter((a) => a.textContent === '同じ章').map((a) => a.hash)).toEqual([
      '#chapter-0-start',
      '#chapter-1-start',
    ]);
    expect(links.find((a) => a.textContent === '他の章')?.hash).toBe('#chapter-1-start');
    expect(links.find((a) => a.textContent === '外部')?.href).toBe('https://example.org/director/#start');
    expect(links.find((a) => a.textContent === '対象外')?.getAttribute('href')).toBe('/other');
    const ids = [...page.querySelectorAll('[id]')].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const link of links.filter((a) => a.getAttribute('href')?.startsWith('#')))
      expect(page.getElementById(link.hash.slice(1))).not.toBeNull();
    const notes = [...page.querySelectorAll('[data-footnote-ref]')];
    expect(notes).toHaveLength(2);
    for (const [index, note] of notes.entries()) {
      expect(note.getAttribute('href')).toBe(`#chapter-${index}-user-content-fn-1`);
      expect(page.getElementById(note.getAttribute('aria-describedby')!)?.textContent).toBe('脚注');
    }
  });

  it('renders GFM tables, code, math, and links while removing executable HTML', () => {
    const { record: document } = parseDocument(
      'lane/README.md',
      '# 操作\n\n## 1. 接続\n\n[入口](../README.md)\n\n| 項目 | 値 |\n| --- | --- |\n| 得点 | 10 |\n\n```json\n{"score":10}\n```\n\n$x^2$\n\n> [!NOTE]\n> 接続を確認します。\n\n<script>alert(1)</script><img src="x" onerror="alert(2)">',
    );
    const html = renderToStaticMarkup(<DocumentMarkdown document={document} />);
    expect(html).toContain('<table>');
    expect(html).toContain('id="1-接続"');
    expect(html).toContain('href="/"');
    expect(html).toContain('katex');
    expect(html).not.toContain('katex-display');
    expect(html).toContain('markdown-alert-note');
    expect(html).toContain('class="heading-anchor"');
    expect(html).toContain('aria-label="見出しへのリンク"');
    expect(html).toContain('hljs');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('onerror');
  });
});

it('opens a dialog, focuses its contents, and returns focus on Escape', async () => {
  function Example() {
    const [open, setOpen] = useState(false);
    return (
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="文書を検索"
        description="キーワードを入力します"
        trigger={<Button>検索する</Button>}
      >
        <input aria-label="検索キーワード" />
      </Dialog>
    );
  }
  const user = userEvent.setup();
  render(<Example />);
  const trigger = screen.getByRole('button', { name: '検索する' });
  await user.click(trigger);
  expect(screen.getByRole('dialog', { name: '文書を検索' })).toBeVisible();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it('renders filenames', () => {
  const { record: document } = parseDocument('README.md', '# Example\n\n```ts:example.ts\nconst value = 1;\n```');
  const html = renderToStaticMarkup(<DocumentMarkdown document={document} />);
  expect(html).toContain('example.ts');
  expect(html).toContain('tabindex="0"');
});
