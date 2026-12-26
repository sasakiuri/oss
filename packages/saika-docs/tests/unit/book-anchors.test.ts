// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { bookAnchors } from '@/entities/document/book-anchors';

describe('bookAnchors', () => {
  const anchors = bookAnchors(['/lane/', '/director/operations/']);

  it('numbers chapters in catalog order and prefixes their element IDs', () => {
    expect(anchors.chapter('/lane/')).toBe('chapter-0');
    expect(anchors.chapter('/director/operations/')).toBe('chapter-1');
    expect(anchors.chapter('/vista/')).toBeUndefined();
    expect(anchors.heading('chapter-1', '大会の準備')).toBe('chapter-1-大会の準備');
  });

  it('points site links at chapters and decoded headings inside the book only', () => {
    expect(anchors.link('/director/operations/', '')).toBe('#chapter-1');
    expect(anchors.link('/director/operations/', '#%E5%A4%A7%E4%BC%9A')).toBe('#chapter-1-大会');
    expect(anchors.link('/vista/', '#setup')).toBeUndefined();
  });
});
