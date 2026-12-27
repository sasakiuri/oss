// SPDX-License-Identifier: Apache-2.0
import type { Root as HtmlRoot } from 'hast';
import type { Root } from 'mdast';
import type { Options } from 'react-markdown';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeSlug from 'rehype-slug';
import remarkBreaks from 'remark-breaks';
import remarkGithubBlockquoteAlert from 'remark-github-blockquote-alert';
import { visit } from 'unist-util-visit';

import type { bookAnchors } from '@/entities/document/book-anchors';
import { diagramFormats, remarkCodeMeta } from '@/entities/document/code-meta';
import { documentHref, siteLinkUrl } from '@/entities/document/links';
import { documentSyntax, remarkDocumentLinks } from '@/entities/document/markdown';

const diagramLanguages = [...diagramFormats.keys()];

// Parse embedded HTML before sanitizing it. Only trusted plugins add markup after sanitization.
const rehypePlugins: NonNullable<Options['rehypePlugins']> = [
  rehypeRaw,
  [
    rehypeSanitize,
    {
      ...defaultSchema,
      attributes: {
        ...defaultSchema.attributes,
        code: [['className', /^language-./, 'math-inline', 'math-display'], 'dataFilename'],
        div: [
          ...(defaultSchema.attributes?.div ?? []),
          ['className', 'markdown-alert', /^markdown-alert-(note|tip|important|warning|caution)$/],
        ],
        p: [...(defaultSchema.attributes?.p ?? []), ['className', 'markdown-alert-title']],
      },
    },
  ],
  rehypeSlug,
];
const headingLinks: NonNullable<Options['rehypePlugins']> = [
  [
    rehypeAutolinkHeadings,
    {
      behavior: 'append',
      properties: { className: ['heading-anchor'], ariaLabel: '見出しへのリンク' },
      content: { type: 'text', value: '#' },
    },
  ],
];

function remarkChapterHeadings() {
  return (tree: Root) => {
    visit(tree, 'heading', (node) => {
      // Reserve h1 for the book title without changing slugs or inline links.
      if (node.depth < 6) node.depth++;
    });
  };
}

interface DocumentOptions {
  sourcePath: string;
  sourceRef: string;
  softBreaks: boolean;
  book?: ReturnType<typeof bookAnchors>;
}

function rehypeDocumentAnchors({ sourcePath, book }: Pick<DocumentOptions, 'sourcePath' | 'book'>) {
  const from = documentHref(sourcePath);
  const chapter = book?.chapter(from);
  return (tree: HtmlRoot) => {
    visit(tree, 'element', ({ properties, tagName }) => {
      if (book && chapter) {
        const { id, ariaDescribedBy } = properties;
        if (typeof id === 'string') properties.id = book.heading(chapter, id);
        if (Array.isArray(ariaDescribedBy))
          properties.ariaDescribedBy = ariaDescribedBy.map((ref) => book.heading(chapter, String(ref)));
      }
      const { href } = properties;
      if (tagName !== 'a' || typeof href !== 'string' || href.startsWith('//')) return;

      // The sanitizer prefixes footnote IDs, but leaves fragment URLs unchanged.
      const note = properties.dataFootnoteRef !== undefined || properties.dataFootnoteBackref !== undefined;
      const resolved = note && href.startsWith('#') ? `#${defaultSchema.clobberPrefix}${href.slice(1)}` : href;
      const url = book && siteLinkUrl(resolved, from);
      properties.href = (url && book?.link(url.pathname, url.hash)) ?? resolved;
    });
  };
}

export function markdownPlugins({
  sourcePath,
  sourceRef,
  softBreaks,
  book,
}: DocumentOptions): Pick<Options, 'remarkPlugins' | 'rehypePlugins' | 'remarkRehypeOptions'> {
  return {
    remarkPlugins: [
      ...documentSyntax,
      remarkCodeMeta,
      ...(book ? [remarkChapterHeadings] : []),
      ...(softBreaks ? [remarkBreaks] : []),
      remarkGithubBlockquoteAlert,
      [remarkDocumentLinks, { sourcePath, sourceRef }],
    ],
    rehypePlugins: [
      ...rehypePlugins,
      [rehypeDocumentAnchors, { sourcePath, book }],
      ...(book ? [] : headingLinks),
      rehypeKatex,
      [rehypeHighlight, { detect: false, ignoreMissing: true, plainText: diagramLanguages }],
    ],
    // rehype-sanitize prefixes every id once, so footnote ids are created without a prefix.
    remarkRehypeOptions: { clobberPrefix: '', footnoteLabel: '脚注', footnoteBackLabel: '本文へ戻る' },
  };
}
