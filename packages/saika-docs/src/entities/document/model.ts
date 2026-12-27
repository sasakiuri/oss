// SPDX-License-Identifier: Apache-2.0
export interface Heading {
  id: string;
  text: string;
  depth: number;
}

export interface DocumentRecord {
  published?: string;
  updated?: string;
  tags?: string[];
  image?: string;
  sourcePath: string;
  slug: string[];
  href: string;
  title: string;
  description: string;
  markdown: string;
  searchSections: SearchDocument[];
  headings: Heading[];
  contents?: NavigationGroup[];
}

export interface SearchDocument {
  id: string;
  title: string;
  section: string;
  text: string;
}

export interface NavigationGroup {
  title: string;
  items: { title: string; href: string }[];
}
