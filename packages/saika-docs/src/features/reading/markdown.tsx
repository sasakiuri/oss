// SPDX-License-Identifier: Apache-2.0
import { toString } from 'hast-util-to-string';
import Image from 'next/image';
import Link from 'next/link';
import Markdown, { type Components } from 'react-markdown';

import type { bookAnchors } from '@/entities/document/book-anchors';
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
  a({ node: _node, href, children, ...props }) {
    if (href?.startsWith('/'))
      return (
        <Link prefetch={false} href={href} {...props}>
          {children}
        </Link>
      );
    const external = /^https?:\/\//.test(href ?? '');
    return (
      <a {...props} href={href} target={external ? '_blank' : undefined} rel={external ? 'noreferrer' : undefined}>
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
  pre: codeRenderer(false),
};

// All chapters may be printed before the reader scrolls to a single diagram.
const bookComponents: Components = { ...components, pre: codeRenderer(true) };

function codeRenderer(eager: boolean): NonNullable<Components['pre']> {
  return function Pre({ node, children }) {
    const code = node?.children[0];
    const classes = code?.type === 'element' ? code.properties.className : [];
    const language = Array.isArray(classes)
      ? String(classes.find((name) => String(name).startsWith('language-')) ?? '').replace('language-', '')
      : '';
    const source = node ? toString(node) : '';
    const diagram = diagramFormats.get(language);
    return diagram === 'dot' ? (
      <DotChart source={source} eager={eager} />
    ) : diagram === 'mermaid' ? (
      <MermaidChart source={source} eager={eager} />
    ) : (
      <CodeBlock
        source={source}
        language={language}
        filename={code?.type === 'element' ? String(code.properties.dataFilename ?? '') : undefined}
      >
        {children}
      </CodeBlock>
    );
  };
}

export function DocumentMarkdown({
  document,
  book,
}: {
  document: DocumentRecord;
  book?: ReturnType<typeof bookAnchors>;
}) {
  const { DOCS_SOURCE_REF, DOCS_SOFT_BREAKS } = readServerEnv();
  const plugins = markdownPlugins({
    sourcePath: document.sourcePath,
    sourceRef: DOCS_SOURCE_REF,
    softBreaks: DOCS_SOFT_BREAKS,
    book,
  });
  return (
    <div className="prose max-w-none">
      <Markdown {...plugins} components={book ? bookComponents : components}>
        {document.markdown}
      </Markdown>
    </div>
  );
}
