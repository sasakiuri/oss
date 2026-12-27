// SPDX-License-Identifier: Apache-2.0
import type { Options } from 'react-markdown';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeSlug from 'rehype-slug';
import remarkBreaks from 'remark-breaks';
import remarkGithubBlockquoteAlert from 'remark-github-blockquote-alert';

import { diagramFormats, remarkCodeMeta } from '@/entities/document/code-meta';
import { documentSyntax, remarkDocumentLinks } from '@/entities/document/markdown';

const diagramLanguages = [...diagramFormats.keys()];

// Parse embedded HTML before sanitizing it. Only trusted plugins add markup after sanitization.
const rehypePlugins: Options['rehypePlugins'] = [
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
  [
    rehypeAutolinkHeadings,
    {
      behavior: 'append',
      properties: { className: ['heading-anchor'], ariaLabel: '見出しへのリンク' },
      content: { type: 'text', value: '#' },
    },
  ],
  rehypeKatex,
  [rehypeHighlight, { detect: false, ignoreMissing: true, plainText: diagramLanguages }],
];

interface DocumentOptions {
  sourcePath: string;
  sourceRef: string;
  softBreaks: boolean;
}

export function markdownPlugins({
  sourcePath,
  sourceRef,
  softBreaks,
}: DocumentOptions): Pick<Options, 'remarkPlugins' | 'rehypePlugins' | 'remarkRehypeOptions'> {
  return {
    remarkPlugins: [
      ...documentSyntax,
      remarkCodeMeta,
      ...(softBreaks ? [remarkBreaks] : []),
      remarkGithubBlockquoteAlert,
      [remarkDocumentLinks, { sourcePath, sourceRef }],
    ],
    rehypePlugins,
    // rehype-sanitize prefixes every id once, so footnote ids are created without a prefix.
    remarkRehypeOptions: { clobberPrefix: '', footnoteLabel: '脚注', footnoteBackLabel: '本文へ戻る' },
  };
}
