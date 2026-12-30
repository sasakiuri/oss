// SPDX-License-Identifier: Apache-2.0
import GithubSlugger from 'github-slugger';
import matter from 'gray-matter';
import type { Nodes, Root } from 'mdast';
import { toString } from 'mdast-util-to-string';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { z } from 'zod';

import { codeMeta, diagramFormats } from './code-meta';
import { documentHref, resolveDocLink } from './links';
import { documentSyntax } from './markdown';
import type { DocumentRecord, NavigationGroup } from './model';

const date = z.preprocess((value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value), z.iso.date());
const metadataSchema = z
  .object({
    title: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    published: date.optional(),
    updated: date.optional(),
    tags: z.array(z.string().min(1).max(50)).max(20).optional(),
    image: z
      .string()
      .regex(/^\/[a-zA-Z0-9/_-]+\.(png|jpe?g|webp|avif)$/)
      .optional(),
  })
  .strict()
  .refine(
    (value) => !value.published || !value.updated || value.updated >= value.published,
    'updated must not precede published',
  );
export const markdownParser = unified().use(remarkParse).use(documentSyntax);

export interface ParsedDocument {
  record: DocumentRecord;
  links: string[];
}

function isSearchContent(node: Nodes): boolean {
  return (
    node.type === 'paragraph' ||
    node.type === 'tableCell' ||
    node.type === 'math' ||
    (node.type === 'code' && !diagramFormats.has(codeMeta(node).language))
  );
}

/** Keep headings, index entries and search sections in the same Markdown traversal order. */
function scanDocument(tree: Root, sourcePath: string, href: string, initialTitle: string | undefined) {
  let title = initialTitle;
  const slugger = new GithubSlugger();
  const headings: DocumentRecord['headings'] = [];
  const links: string[] = [];
  // INDEX.md defines the reading order for guides beyond the main entry points.
  const contents: NavigationGroup[] | undefined = sourcePath === 'INDEX.md' ? [] : undefined;
  const overview = { id: href, section: '', text: '' };
  let section = overview;
  const sections = [overview];
  visit(tree, (node) => {
    if (node.type === 'link' || node.type === 'definition') {
      const target = resolveDocLink(node.url, sourcePath);
      links.push(target);
      if (node.type === 'link' && target.startsWith('/') && !/[?#]/.test(target)) {
        contents?.at(-1)?.items.push({ href: target, title: toString(node) });
      }
      return;
    }
    if (node.type === 'heading') {
      const text = toString(node);
      const id = slugger.slug(text);
      if (node.depth === 2 || node.depth === 3) contents?.push({ title: text, items: [] });
      if (node.depth === 1) title ??= text;
      headings.push({ id, text, depth: node.depth });
      // The document entry already covers its title and opening paragraphs.
      if (headings.length === 1 && node.depth === 1 && title === text) return;
      section = { id: `${href}#${id}`, section: text, text: '' };
      sections.push(section);
      return;
    }
    if (isSearchContent(node)) {
      // Keep adjacent cells and list items separate, including inside block quotes.
      section.text += (section.text ? '\n' : '') + toString(node, { includeHtml: false });
    }
  });
  return { title: title ?? sourcePath, headings, links, contents, overview, sections };
}

export function parseDocument(sourcePath: string, source: string): ParsedDocument {
  // Passing options disables gray-matter's process-wide cache of every edit, including failed parses.
  const { content, data } = matter(source, {});
  const metadata = metadataSchema.parse(data);
  const tree = markdownParser.parse(content);
  const href = documentHref(sourcePath);
  const {
    title: documentTitle,
    headings,
    links,
    contents,
    overview,
    sections,
  } = scanDocument(tree, sourcePath, href, metadata.title);
  let description = metadata.description;
  // Changesets generates a package heading followed by version lists, with no introduction.
  // Keep the original Markdown and its heading IDs intact for repository and book links.
  if (sourcePath === 'CHANGELOG.md') {
    overview.section = 'Saika Docs の変更履歴（Changelog）';
    description ??= 'Saika Docs の各バージョンの変更点を新しい順に掲載します。';
    overview.text = [documentTitle, overview.text || description].join('\n');
  }
  description ??= toString(tree.children.find((node) => node.type === 'paragraph') ?? { type: 'text', value: '' });
  const record = {
    ...metadata,
    ...(contents && { contents }),
    sourcePath,
    slug: href.split('/').filter(Boolean),
    href,
    title: documentTitle,
    description: description.slice(0, 160),
    markdown: content,
    searchSections: sections.map((entry) => ({ ...entry, title: documentTitle })),
    headings,
  };
  return { record, links };
}
