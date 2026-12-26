// SPDX-License-Identifier: Apache-2.0
import { access, copyFile, mkdir, writeFile } from 'node:fs/promises';

import remarkStringify from 'remark-stringify';
import { visit } from 'unist-util-visit';

import { bookAnchors } from '../src/entities/document/book-anchors';
import { codeMeta, diagramFormats } from '../src/entities/document/code-meta';
import { resolveDocLink, siteLinkUrl } from '../src/entities/document/links';
import { markdownParser } from '../src/entities/document/parse';
import { readServerEnv } from '../src/shared/config/env';

import { diagramAssetStem } from './lib/artifact.mjs';
import { readDocumentCatalog } from './lib/document-catalog';

const directory = 'dist/docs';
await mkdir(`${directory}/diagrams`, { recursive: true });
const documents = await readDocumentCatalog();
const { DOCS_SOURCE_REF } = readServerEnv();
const anchors = bookAnchors(documents.map((doc) => doc.href));
const processor = markdownParser().use(remarkStringify);
const chapters: string[] = [];
const images = new Set<string>();
for (const document of documents) {
  const tree = processor.parse(document.markdown);
  const prefix = anchors.chapter(document.href)!;
  const headings = document.headings.values();
  visit(tree, (node, index, parent) => {
    if (node.type === 'code' && parent && index !== undefined && diagramFormats.has(codeMeta(node).language)) {
      const image = `${diagramAssetStem(node.value)}.png`;
      images.add(image);
      parent.children[index] = { type: 'paragraph', children: [{ type: 'image', alt: '文書内の図', url: image }] };
    }
    if (node.type === 'heading') {
      // Pandoc attributes are kept as raw inline HTML then restored after Markdown serialization.
      node.children.push({ type: 'html', value: ` {#${anchors.heading(prefix, headings.next().value!.id)}}` });
    }
    if (node.type === 'link' || node.type === 'definition') {
      const resolved = resolveDocLink(node.url, document.sourcePath, DOCS_SOURCE_REF);
      const url = siteLinkUrl(resolved, document.href);
      const target = url && anchors.link(url.pathname, url.hash);
      if (target) node.url = target;
      else if (!url) node.url = resolved;
    }
  });
  chapters.push(`[]{#${prefix}}\n\n${processor.stringify(tree)}`);
}
await Promise.all([...images].map((image) => access(`${directory}/${image}`)));
await writeFile(`${directory}/saika-manual.md`, chapters.join('\n\n\\newpage\n\n'));
for (const file of ['pandoc-diagrams.lua', 'pandoc.yaml']) await copyFile(`scripts/${file}`, `${directory}/${file}`);
console.log('Prepared Pandoc chapters with unique heading IDs, internal links and rendered diagrams.');
