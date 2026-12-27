// SPDX-License-Identifier: Apache-2.0
'use client';
import { sendGTMEvent } from '@next/third-parties/google';
import { useReportWebVitals } from 'next/web-vitals';
import { useEffect } from 'react';

import { publicEnv } from '../config/env';
import { withBasePath } from '../config/site';

function WebVitals() {
  useReportWebVitals((metric) => {
    if (!publicEnv.NEXT_PUBLIC_WEB_VITALS || process.env.NODE_ENV !== 'production') return;
    const body = JSON.stringify({ name: metric.name, value: metric.value, rating: metric.rating, id: metric.id });
    navigator.sendBeacon(withBasePath('/api/vitals/'), new Blob([body], { type: 'application/json' }));
  });
  return null;
}

function loadScript(id: string, src: string) {
  const script = document.createElement('script');
  script.id = id;
  script.src = src;
  script.async = true;
  document.head.append(script);
}

type Clarity = ((...args: unknown[]) => void) & { q?: unknown[][] };

// Page hashes cover the generated HTML. Initialize queues in the bundled code,
// so hydration never needs permission to execute additional inline scripts.
function startAnalytics() {
  const { NEXT_PUBLIC_GTM_ID: gtm, NEXT_PUBLIC_CLARITY_ID: clarity } = publicEnv;
  if (gtm && !document.getElementById('_next-gtm')) {
    sendGTMEvent({ 'gtm.start': Date.now(), event: 'gtm.js' });
    loadScript('_next-gtm', `https://www.googletagmanager.com/gtm.js?id=${gtm}`);
  }
  if (clarity && !document.getElementById('clarity')) {
    const host = window as Window & { clarity?: Clarity };
    const queue: Clarity = (...args) => {
      (queue.q ??= []).push(args);
    };
    host.clarity ??= queue;
    loadScript('clarity', `https://www.clarity.ms/tag/${clarity}`);
  }
}

export function Telemetry() {
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') startAnalytics();
    if (process.env.NODE_ENV === 'development' && publicEnv.NEXT_PUBLIC_DEV_AXE) {
      void Promise.all([import('@axe-core/react'), import('react'), import('react-dom')]).then(
        ([axe, React, ReactDOM]) => axe.default(React, ReactDOM, 1000),
      );
    }
  }, []);
  return <WebVitals />;
}
