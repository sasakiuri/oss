// SPDX-License-Identifier: Apache-2.0
import type { SearchDocument } from '@/entities/document/model';

interface SearchQuery {
  readonly phrase: string;
  readonly terms: readonly string[];
  readonly literals: readonly string[];
}

function normalize(text: string) {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ');
}

export function prepareSearchQuery(query: string): SearchQuery {
  const phrase = normalize(query);
  const terms = phrase.split(' ');
  // Bigrams can occur far apart or in different fields. Keep an unspaced Japanese run
  // together, as well as command names, shortcuts and addresses split by punctuation.
  const literals =
    phrase.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{3,}|\[[a-f\d:]+\]|\w+(?:[-.+:]+\w+)+/gu) ??
    [];
  return { phrase, terms, literals };
}

/** Lower values come first. A match with no rank should be omitted from the results. */
export function rankSearchMatch({ phrase, terms, literals }: SearchQuery, match: SearchDocument): number | undefined {
  const title = normalize(match.title);
  const heading = normalize(match.section);
  const body = normalize(match.text);
  if (literals.some((term) => !title.includes(term) && !heading.includes(term) && !body.includes(term))) return;
  // A title is attached to every section. A title-only match needs one page link.
  if (
    heading &&
    terms.every((term) => title.includes(term)) &&
    !terms.every((term) => heading.includes(term) || body.includes(term))
  )
    return;

  const label = heading || title;
  if (label === phrase) return 0;
  if (label.startsWith(phrase)) return 1;
  if (label.includes(phrase)) return 2;
  // A guide and its section can name the whole topic, even when the words are separated.
  if (terms.length > 1 && terms.every((term) => label.includes(term))) return 3;
  if (terms.length > 1 && terms.every((term) => title.includes(term) || heading.includes(term))) return 4;

  // Current instructions take precedence over mentions in release history.
  // Explicit searches for the changelog or a release heading retain their rank.
  const bodyRank = body.includes(phrase) ? 5 : 6;
  return match.id.startsWith('/changelog/') && !terms.includes(title) ? bodyRank + 2 : bodyRank;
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
