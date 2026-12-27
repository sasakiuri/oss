// SPDX-License-Identifier: Apache-2.0
import type { Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { visit } from 'unist-util-visit';

import { resolveDocLink } from './links';

/** The catalog, book export and site renderer must recognize the same Markdown constructs. */
export const documentSyntax = [remarkGfm, remarkMath];

export function remarkDocumentLinks(options: { sourcePath: string; sourceRef: string }) {
  return (tree: Root) => {
    visit(tree, (node) => {
      if (node.type === 'link' || node.type === 'definition')
        node.url = resolveDocLink(node.url, options.sourcePath, options.sourceRef);
    });
  };
}
