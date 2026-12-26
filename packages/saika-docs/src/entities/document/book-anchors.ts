// SPDX-License-Identifier: Apache-2.0
/**
 * Anchors of the single-file manual that the HTML, PDF and Pandoc outputs share. Each document is a chapter
 * `chapter-<index>` in catalog order, its heading IDs are prefixed with the chapter, and a site link to a document
 * becomes a link to its chapter or heading.
 */
export function bookAnchors(hrefs: readonly string[]) {
  const chapters = new Map(hrefs.map((href, index) => [href, `chapter-${index}`]));
  return {
    /** The chapter anchor of a document, or undefined for a page outside the book. */
    chapter: (href: string) => chapters.get(href),
    /** The anchor of a heading or other element ID inside a chapter. */
    heading: (chapter: string, id: string) => `${chapter}-${id}`,
    /** The in-book fragment for a site link's path and `#hash`, or undefined when the path is outside the book. */
    link(pathname: string, hash: string) {
      const chapter = chapters.get(pathname);
      return chapter && `#${chapter}${hash ? `-${decodeURIComponent(hash.slice(1))}` : ''}`;
    },
  };
}
