// SPDX-License-Identifier: Apache-2.0
import MiniSearch from 'minisearch';

import type { SearchDocument } from '@/entities/document/model';

// MiniSearch scans sibling edges when adding a term. Group Japanese initials by high byte
// so each insertion need not scan thousands of unrelated kanji. The marker is outside
// the letters, digits and underscores accepted as ordinary terms.
const japaneseGroup = 0xe000;

function japaneseKey(first: string, second = ''): string {
  const group = String.fromCharCode(japaneseGroup + (first.charCodeAt(0) >>> 8));
  // Double both lengths to preserve the prefix scoring ratio, including surrogate pairs.
  // Leave the second character first in its branch so tied matches retain their order.
  return group.repeat(first.length) + first + second.repeat(2);
}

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
            ? characters.map((character) => japaneseKey(character))
            : characters.slice(1).map((character, i) => japaneseKey(characters[i]!, character));
        }),
    searchOptions: {
      prefix: true,
      // The original Japanese bigrams were too short to allow a fuzzy edit.
      fuzzy: (term) => {
        const initial = term.charCodeAt(0);
        return initial >= japaneseGroup && initial < japaneseGroup + 256 ? false : 0.1;
      },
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
