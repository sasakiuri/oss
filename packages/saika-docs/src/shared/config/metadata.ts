// SPDX-License-Identifier: Apache-2.0
import type { Metadata } from 'next';

import { absoluteUrl, site } from './site';

export const feedAlternates = { types: { 'application/rss+xml': absoluteUrl('/rss.xml') } };

export function pageMetadata(title: string, description: string, path: string): Metadata {
  return {
    title: title === site.name ? { absolute: title } : title,
    description,
    alternates: { ...feedAlternates, canonical: absoluteUrl(path) },
    openGraph: {
      type: 'website',
      locale: 'ja_JP',
      siteName: site.name,
      title,
      description,
      url: absoluteUrl(path),
      images: [{ url: absoluteUrl('/opengraph-image.png'), width: 1200, height: 630, alt: site.name }],
    },
    twitter: { card: 'summary_large_image', title, description, images: [absoluteUrl('/opengraph-image.png')] },
  };
}
