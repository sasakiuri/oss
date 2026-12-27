// SPDX-License-Identifier: Apache-2.0
import GithubSlugger from 'github-slugger';
import matter from 'gray-matter';
import type { Root } from 'mdast';
import { toString } from 'mdast-util-to-string';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { z } from 'zod';

import { codeMeta, diagramFormats } from './code-meta';
import { documentHref, resolveDocLink } from './links';
import type { DocumentRecord } from './model';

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
export const markdownParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

export interface ParsedDocument {
  record: DocumentRecord;
  links: string[];
}

export function parseDocument(sourcePath: string, source: string): ParsedDocument {
  const { content, data } = matter(source);
  const metadata = metadataSchema.parse(data);
  const tree = markdownParser.parse(content);
  const slugger = new GithubSlugger();
  const headings: DocumentRecord['headings'] = [];
  let title = metadata.title;
  const links: string[] = [];
  const href = documentHref(sourcePath);
  let section = { id: href, section: '', text: '' };
  const sections = [section];
  visit(tree, (node) => {
    if (node.type === 'link' || node.type === 'definition') links.push(resolveDocLink(node.url, sourcePath));
    if (node.type === 'heading') {
      const text = toString(node);
      const id = slugger.slug(text);
      if (node.depth === 1) title ??= text;
      headings.push({ id, text, depth: node.depth });
      // The document entry already covers its title and opening paragraphs.
      if (headings.length === 1 && node.depth === 1 && title === text) return;
      section = { id: `${href}#${id}`, section: text, text: '' };
      sections.push(section);
    } else if (
      node.type === 'paragraph' ||
      node.type === 'tableCell' ||
      node.type === 'math' ||
      (node.type === 'code' && !diagramFormats.has(codeMeta(node).language))
    ) {
      // Keep adjacent cells and list items separate, including inside block quotes.
      section.text += (section.text ? '\n' : '') + toString(node, { includeHtml: false });
    }
  });
  const documentTitle = title ?? sourcePath;
  const description =
    metadata.description ??
    toString(tree.children.find((node) => node.type === 'paragraph') ?? { type: 'text', value: '' });
  const record = {
    ...metadata,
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

export function remarkDocumentLinks(options: { sourcePath: string; sourceRef: string }) {
  return (tree: Root) => {
    visit(tree, (node) => {
      if (node.type === 'link' || node.type === 'definition')
        node.url = resolveDocLink(node.url, options.sourcePath, options.sourceRef);
    });
  };
}
