// SPDX-License-Identifier: Apache-2.0
import { useMemo, useRef, useState } from 'react';

/** One page of a Node desk list and the cursor of the page after it. */
export interface CursorPage<T> {
  readonly items: readonly T[];
  readonly next: string | null;
}

export interface CursorPages<T> {
  /** The listed rows; null before a first page is shown and after `clear`. */
  readonly items: readonly T[] | null;
  /** The cursor of the next page; null when no further page exists. */
  readonly next: string | null;
  /** Lists a first page in place of the listed rows. */
  readonly showFirst: (page: CursorPage<T>) => void;
  /** Appends a later page. A row whose ID is already listed is not listed again. */
  readonly showMore: (page: CursorPage<T>) => void;
  /** Changes the listed rows without paging, such as after a command. Nothing changes while no row is listed. */
  readonly update: (change: (items: readonly T[]) => readonly T[]) => void;
  /** Forgets the rows and the cursor. */
  readonly clear: () => void;
}

const empty = { items: null, next: null };

/** The rows and cursor of a Node desk list that loads page by page. `idOf` is read when a page is appended. */
export function useCursorPages<T>(idOf: (item: T) => string): CursorPages<T> {
  const [pages, setPages] = useState<{ items: readonly T[] | null; next: string | null }>(empty);
  const latestIdOf = useRef(idOf);
  latestIdOf.current = idOf;
  const commands = useMemo(
    () => ({
      showFirst: (page: CursorPage<T>) => setPages({ items: page.items, next: page.next }),
      showMore: (page: CursorPage<T>) =>
        setPages((old) => {
          const listed = new Set(old.items?.map((item) => latestIdOf.current(item)));
          return {
            items: [...(old.items ?? []), ...page.items.filter((item) => !listed.has(latestIdOf.current(item)))],
            next: page.next,
          };
        }),
      update: (change: (items: readonly T[]) => readonly T[]) =>
        setPages((old) => (old.items ? { ...old, items: change(old.items) } : old)),
      clear: () => setPages(empty),
    }),
    [],
  );
  return { items: pages.items, next: pages.next, ...commands };
}
