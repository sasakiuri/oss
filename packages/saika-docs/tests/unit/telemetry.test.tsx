// SPDX-License-Identifier: Apache-2.0
import { render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { Telemetry } from '@/shared/telemetry/client';

const settings = vi.hoisted(() => ({
  NEXT_PUBLIC_GTM_ID: '',
  NEXT_PUBLIC_CLARITY_ID: '',
  NEXT_PUBLIC_SITE_URL: 'https://example.test',
  NEXT_PUBLIC_BASE_PATH: '',
}));
vi.mock('@/shared/config/env', () => ({ publicEnv: settings }));
vi.mock('next/web-vitals', () => ({ useReportWebVitals: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  document.querySelectorAll('script').forEach((script) => script.remove());
  Reflect.deleteProperty(window, 'dataLayer');
  Reflect.deleteProperty(window, 'clarity');
  settings.NEXT_PUBLIC_GTM_ID = '';
  settings.NEXT_PUBLIC_CLARITY_ID = '';
});

it('does not load analytics by default or during development', () => {
  vi.stubEnv('NODE_ENV', 'production');
  render(<Telemetry />).unmount();
  vi.stubEnv('NODE_ENV', 'development');
  settings.NEXT_PUBLIC_GTM_ID = 'GTM-EXAMPLE';
  settings.NEXT_PUBLIC_CLARITY_ID = 'example';
  render(<Telemetry />);
  expect(document.scripts).toHaveLength(0);
  expect(window).not.toHaveProperty('dataLayer');
  expect(window).not.toHaveProperty('clarity');
});

it.each([
  ['NEXT_PUBLIC_GTM_ID', 'GTM-EXAMPLE', 'www.googletagmanager.com'],
  ['NEXT_PUBLIC_CLARITY_ID', 'example', 'www.clarity.ms'],
] as const)('only loads the host configured by %s', (key, id, host) => {
  vi.stubEnv('NODE_ENV', 'production');
  settings[key] = id;
  render(<Telemetry />);
  expect([...document.scripts].map((script) => new URL(script.src).hostname)).toEqual([host]);
});

it('initializes each configured service once without dynamically injecting inline scripts', () => {
  vi.stubEnv('NODE_ENV', 'production');
  settings.NEXT_PUBLIC_GTM_ID = 'GTM-EXAMPLE';
  settings.NEXT_PUBLIC_CLARITY_ID = 'example';
  render(<Telemetry />).unmount();
  render(<Telemetry />);
  expect([...document.scripts].map((script) => script.src)).toEqual([
    'https://www.googletagmanager.com/gtm.js?id=GTM-EXAMPLE',
    'https://www.clarity.ms/tag/example',
  ]);
  for (const script of document.scripts) {
    expect(script.async).toBe(true);
    expect(script.textContent).toBe('');
  }
  expect(window).toHaveProperty('dataLayer', [{ event: 'gtm.js', 'gtm.start': expect.any(Number) }]);
  const clarity = Reflect.get(window, 'clarity');
  clarity('event', 'ready');
  expect(clarity.q).toEqual([['event', 'ready']]);
});
