// SPDX-License-Identifier: Apache-2.0
'use client';
import { useEffect, useState, type RefObject } from 'react';

/** Print diagrams render eagerly. Articles wait for the first intersection. */
export function useFirstVisible(element: RefObject<Element | null>, eager = false) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = element.current;
    if (!node || eager) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [element, eager]);
  return eager || visible;
}
