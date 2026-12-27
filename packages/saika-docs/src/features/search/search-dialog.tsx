// SPDX-License-Identifier: Apache-2.0
'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Search } from 'lucide-react';
import Link from 'next/link';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';

import type { SearchDocument } from '@/entities/document/model';
import { withBasePath } from '@/shared/config/site';
import { Button } from '@/shared/ui/button';
import { Dialog } from '@/shared/ui/dialog';

import { createSearchIndexAsync, searchExcerpt, searchManuals } from './search-index';

const searchSchema: z.ZodType<SearchDocument[]> = z.array(
  z.object({ id: z.string(), title: z.string(), section: z.string(), text: z.string() }),
);

const pageSize = 20;

export function SearchDialog() {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [limit, setLimit] = useState(pageSize);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const {
    data: index,
    isPending,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['document-search'],
    enabled: open,
    queryFn: async ({ signal }) => {
      const response = await fetch(withBasePath('/search-index.json'), { signal });
      if (!response.ok) throw new Error('Search index unavailable');
      // Index construction can also fail (for example, on duplicate document IDs).
      return createSearchIndexAsync(searchSchema.parse(await response.json()), signal);
    },
  });
  const results = useMemo(() => (index ? searchManuals(index, deferredQuery) : []), [index, deferredQuery]);
  const remaining = results.length - limit;
  useEffect(() => {
    if (limit > pageSize) list.current?.children[limit - pageSize]?.querySelector('a')?.focus();
  }, [limit]);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="文書を検索"
      initialFocus={input}
      description="空白で区切ると、すべての語を含む節を検索できます。Tab キーで結果を選べます。"
      trigger={
        <Button
          variant="outline"
          className="text-subtle min-h-9 gap-2 px-2.5 sm:h-9 sm:w-52 sm:justify-start"
          aria-label="文書を検索"
        >
          <Search size={15} strokeWidth={1.5} aria-hidden="true" />
          <span className="hidden text-[13px] sm:inline">文書を検索</span>
          <kbd className="border-line ml-auto hidden rounded border px-1 text-[10px] sm:inline">Ctrl K</kbd>
        </Button>
      }
    >
      <label className="sr-only" htmlFor="document-search">
        検索キーワード
      </label>
      <input
        ref={input}
        id="document-search"
        type="search"
        placeholder="例：Director バックアップ"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setLimit(pageSize);
        }}
        className="border-line bg-muted mb-4 h-12 w-full rounded-lg border px-4 text-base"
        autoComplete="off"
      />
      <div role="status" className="text-subtle mb-3 text-sm">
        {isPending
          ? '検索を準備しています…'
          : isError
            ? '検索データを読み込めませんでした。'
            : !deferredQuery.trim()
              ? 'キーワードを入力してください。'
              : results.length === 0
                ? '見つかりませんでした。語を短くするか、「試射 射数」のように空白で区切ってください。'
                : `${results.length} 件の検索結果${remaining > 0 ? `（${limit} 件を表示）` : ''}`}
      </div>
      {isError && <Button onClick={() => void refetch()}>再試行</Button>}
      <ul ref={list} aria-label="検索結果" className="space-y-2">
        {results.slice(0, limit).map((result) => (
          <li key={result.id}>
            <Link
              href={result.id}
              prefetch={false}
              onClick={() => setOpen(false)}
              className="border-line hover:bg-muted flex items-start justify-between gap-3 rounded-xl border p-4"
            >
              <div className="min-w-0 wrap-anywhere">
                <div className="text-brand text-sm font-semibold">{result.title}</div>
                {result.section && <p className="mt-1 text-sm">{result.section}</p>}
                <p className="text-subtle mt-1 line-clamp-2 text-xs">{searchExcerpt(result.text, deferredQuery)}</p>
              </div>
              <ArrowUpRight className="text-subtle mt-1 shrink-0" size={16} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
      {remaining > 0 && (
        <Button variant="outline" className="mt-4 w-full" onClick={() => setLimit((current) => current + pageSize)}>
          次の {Math.min(pageSize, remaining)} 件を表示
        </Button>
      )}
    </Dialog>
  );
}
