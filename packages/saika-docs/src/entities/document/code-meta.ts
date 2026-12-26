// SPDX-License-Identifier: Apache-2.0
import type { Code, Root } from 'mdast';
import { visit } from 'unist-util-visit';

export const diagramFormats: ReadonlyMap<string, 'dot' | 'mermaid'> = new Map([
  ['dot', 'dot'],
  ['graphviz', 'dot'],
  ['mermaid', 'mermaid'],
]);

export function codeMeta(node: Code) {
  const [language = '', ...parts] = (node.lang ?? '').split(':');
  const filename = parts.join(':') || node.meta?.match(/(?:^|\s)filename="([^"]+)"/)?.[1];
  return { language, filename };
}

export function remarkCodeMeta() {
  return (tree: Root) => {
    visit(tree, 'code', (node) => {
      const { language, filename } = codeMeta(node);
      if (language) node.lang = language;
      if (filename)
        node.data = {
          ...node.data,
          hProperties: { ...node.data?.hProperties, 'data-filename': filename.slice(0, 200) },
        };
    });
  };
}
