// SPDX-License-Identifier: Apache-2.0
import MiniSearch from 'minisearch';

import type { SearchDocument } from '@/entities/document/model';

import { prepareSearchQuery, rankSearchMatch } from './search-query';

export { searchExcerpt } from './search-query';

// MiniSearch scans sibling edges when adding a term. Hex digits divide Japanese initials
// into branches of at most 16 instead of scanning all 256 characters of a Unicode block.
// Ordinary terms contain only letters, digits and underscores. Keep even fuzzy matches separate.
const japaneseMarker = '::::';

function japaneseKey(first: string, second = ''): string {
  // A power of two keeps the prefix scoring ratio exact, including for surrogate pairs.
  // Leave the second character first in its branch to preserve insertion order for ties.
  const width = 8;
  const initial = first
    .codePointAt(0)!
    .toString(16)
    .padStart(first.length * width - japaneseMarker.length, '0');
  return japaneseMarker + initial + second.repeat(width);
}

export function createSearchIndex(documents: SearchDocument[]) {
  const index = new MiniSearch<SearchDocument>({
    fields: ['title', 'section', 'text'],
    storeFields: ['title', 'section', 'text'],
    // Browser ICU dictionaries segment compound Japanese words differently.
    // Stable bigrams also find terms within compounds such as 「射座番号」.
    tokenize: (text, field) =>
      text
        .normalize('NFKC')
        // Capture Japanese runs before matching other letters, so IPv4アドレス keeps IPv4 intact.
        .split(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+)/u)
        .flatMap((word, index) => {
          if (index % 2 === 0) return word.match(/[\p{L}\p{N}_]+/gu) ?? [];
          const characters = Array.from(word);
          // A one-character prefix should also find the end of a Japanese word.
          // Only index the trailing character. Query bigrams work inside longer words.
          const initials = field || characters.length < 2 ? characters : characters.slice(0, -1);
          return initials.map((character, i) => japaneseKey(character, characters[i + 1]));
        }),
    searchOptions: {
      combineWith: 'AND',
      prefix: true,
      // The original Japanese bigrams were too short to allow a fuzzy edit.
      fuzzy: (term) => (term.startsWith(japaneseMarker) ? false : 0.1),
      boost: { title: 4, section: 6, text: 1 },
    },
  });
  index.addAll(documents);
  return index;
}

// Let the dialog paint and accept input during a large build. Only publish the complete index.
export async function createSearchIndexAsync(documents: SearchDocument[], signal: AbortSignal) {
  signal.throwIfAborted();
  const index = createSearchIndex([]);
  // Queue the next turn before doing the work so the timer delay overlaps indexing.
  const sliceMs = 16;
  const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  let resume = nextTurn();
  let started = performance.now();
  for (const document of documents) {
    if (performance.now() - started >= sliceMs) {
      await resume;
      signal.throwIfAborted();
      resume = nextTurn();
      started = performance.now();
    }
    index.add(document);
  }
  return index;
}

export function searchManuals(index: MiniSearch<SearchDocument>, query: string): SearchDocument[] {
  const prepared = prepareSearchQuery(query);
  if (!prepared.phrase) return [];
  const matches: { rank: number; match: SearchDocument }[] = [];
  for (const { id, title, section, text } of index.search(prepared.phrase)) {
    const match: SearchDocument = { id, title, section, text };
    const rank = rankSearchMatch(prepared, match);
    if (rank !== undefined) matches.push({ rank, match });
  }
  // Stable sort keeps the index relevance score within each group.
  return matches.sort((a, b) => a.rank - b.rank).map(({ match }) => match);
}
