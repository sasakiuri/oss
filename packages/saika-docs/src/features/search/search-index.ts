// SPDX-License-Identifier: Apache-2.0
import MiniSearch from 'minisearch';

import type { SearchDocument } from '@/entities/document/model';

export function createSearchIndex(documents: SearchDocument[]) {
  const index = new MiniSearch<SearchDocument>({
    fields: ['title', 'section', 'text'],
    storeFields: ['title', 'section', 'text'],
    // Browser ICU dictionaries segment compound Japanese words differently.
    // Stable bigrams also find terms within compounds such as 「射座番号」.
    tokenize: (text) =>
      text
        .normalize('NFKC')
        // Capture Japanese runs before matching other letters, so IPv4アドレス keeps IPv4 intact.
        .split(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+)/u)
        .flatMap((word, index) => {
          if (index % 2 === 0) return word.match(/[\p{L}\p{N}_]+/gu) ?? [];
          const characters = Array.from(word);
          return characters.length < 2
            ? characters
            : characters.slice(1).map((character, i) => characters[i] + character);
        }),
    searchOptions: { prefix: true, fuzzy: 0.1, boost: { title: 4, section: 6, text: 1 } },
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
