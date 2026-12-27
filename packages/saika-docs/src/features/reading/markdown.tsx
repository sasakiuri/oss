// SPDX-License-Identifier: Apache-2.0
import { toString } from 'hast-util-to-string';
import Image from 'next/image';
import Link from 'next/link';
import Markdown, { type Components } from 'react-markdown';
import { defaultSchema } from 'rehype-sanitize';

import { diagramFormats } from '@/entities/document/code-meta';
import type { DocumentRecord } from '@/entities/document/model';
import { readServerEnv } from '@/shared/config/env';

import { CodeBlock } from './code-block';
import { DotChart } from './dot-chart';
import { markdownPlugins } from './markdown-plugins';
import { MermaidChart } from './mermaid-chart';

const components: Components = {
  img({ src, alt, width, height }) {
    const image = typeof src === 'string' ? src : '';
    const w = Number(width);
    const h = Number(height);
    if (image && w > 0 && h > 0)
      return <Image src={image} alt={alt ?? ''} width={w} height={h} sizes="(max-width: 768px) 100vw, 900px" />;
    // Without source dimensions, preserve the image's natural ratio and decorative empty alt.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={image} alt={alt ?? ''} loading="lazy" decoding="async" />;
  },
  a({ node, href, children, ...props }) {
    if (href?.startsWith('/'))
      return (
        <Link prefetch={false} href={href} {...props}>
          {children}
        </Link>
      );
    const footnote =
      node?.properties.dataFootnoteRef !== undefined || node?.properties.dataFootnoteBackref !== undefined;
    const external = /^https?:\/\//.test(href ?? '');
    return (
      <a
        {...props}
        // Footnote links point at the ids that rehype-sanitize prefixed.
        href={footnote && href?.startsWith('#') ? `#${defaultSchema.clobberPrefix}${href.slice(1)}` : href}
        target={external ? '_blank' : undefined}
        rel={external ? 'noreferrer' : undefined}
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return (
      <div className="table-scroll" tabIndex={0} role="region" aria-label="表（横にスクロールできます）">
        <table>{children}</table>
      </div>
    );
  },
  pre({ node, children }) {
    const code = node?.children[0];
    const classes = code?.type === 'element' ? code.properties.className : [];
    const language = Array.isArray(classes)
      ? String(classes.find((name) => String(name).startsWith('language-')) ?? '').replace('language-', '')
      : '';
    const source = node ? toString(node) : '';
    const diagram = diagramFormats.get(language);
    return diagram === 'dot' ? (
      <DotChart source={source} />
    ) : diagram === 'mermaid' ? (
      <MermaidChart source={source} />
    ) : (
      <CodeBlock
        source={source}
        language={language}
        filename={code?.type === 'element' ? String(code.properties.dataFilename ?? '') : undefined}
      >
        {children}
      </CodeBlock>
    );
  },
};

export function DocumentMarkdown({ document, chapter = false }: { document: DocumentRecord; chapter?: boolean }) {
  const { DOCS_SOURCE_REF, DOCS_SOFT_BREAKS } = readServerEnv();
  const plugins = markdownPlugins({
    sourcePath: document.sourcePath,
    sourceRef: DOCS_SOURCE_REF,
    softBreaks: DOCS_SOFT_BREAKS,
    chapter,
  });
  return (
    <div className="prose max-w-none">
      <Markdown {...plugins} components={components}>
        {document.markdown}
      </Markdown>
    </div>
  );
}
