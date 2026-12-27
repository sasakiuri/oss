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

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

export function searchManuals(index: MiniSearch<SearchDocument>, query: string): SearchDocument[] {
  const phrase = normalize(query);
  if (!phrase) return [];
  const terms = phrase.split(' ');
  // Bigrams can occur far apart or in different fields. Keep an unspaced Japanese run
  // together, as well as command names, shortcuts and addresses split by punctuation.
  const literals =
    phrase.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{3,}|\[[a-f\d:]+\]|\w+(?:[-.+:]+\w+)+/gu) ??
    [];
  const matches: { rank: number; match: SearchDocument }[] = [];
  for (const { id, title: name, section, text } of index.search(phrase)) {
    const title = normalize(name);
    const heading = normalize(section);
    const body = normalize(text);
    if (literals.some((term) => !title.includes(term) && !heading.includes(term) && !body.includes(term))) continue;
    // A title is attached to every section. A title-only match needs one page link.
    if (
      heading &&
      terms.every((term) => title.includes(term)) &&
      !terms.every((term) => heading.includes(term) || body.includes(term))
    )
      continue;

    const label = heading || title;
    let rank = 6;
    if (label === phrase) rank = 0;
    else if (label.startsWith(phrase)) rank = 1;
    else if (label.includes(phrase)) rank = 2;
    // A guide and its section can name the whole topic, even when the words are separated.
    else if (terms.length > 1 && terms.every((term) => label.includes(term))) rank = 3;
    else if (terms.length > 1 && terms.every((term) => title.includes(term) || heading.includes(term))) rank = 4;
    else if (body.includes(phrase)) rank = 5;
    // Current instructions take precedence over mentions in release history.
    // Explicit searches for the changelog or a release heading retain their rank.
    if (rank >= 5 && id.startsWith('/changelog/') && !terms.includes(title)) rank += 2;
    matches.push({ rank, match: { id, title: name, section, text } });
  }
  // Stable sort keeps the index relevance score within each group.
  return matches.sort((a, b) => a.rank - b.rank).map(({ match }) => match);
}

/** Show nearby text even when the hit occurs at the end of a long paragraph or table. */
export function searchExcerpt(text: string, query: string): string {
  const compact = text.trim().replace(/\s+/gu, ' ');
  if (compact.length <= 160) return compact;

  const body = normalize(compact);
  const phrase = normalize(query);
  const terms = [phrase, ...phrase.split(' ').sort((a, b) => b.length - a.length)];
  const position = terms.map((term) => body.indexOf(term)).find((i) => i >= 0) ?? 0;
  // Count code points so a cut never splits a supplementary Han character.
  const characters = Array.from(compact);
  const start = Math.max(0, Array.from(compact.slice(0, position)).length - 14);
  return start === 0 ? characters.slice(0, 160).join('') : '…' + characters.slice(start, start + 159).join('');
}
