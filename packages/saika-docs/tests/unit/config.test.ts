// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, onTestFinished } from 'vitest';

import { parseEnvironment, publicEnvSchema, serverEnvSchema } from '@/shared/config/env';
import { pageMetadata } from '@/shared/config/metadata';
import { createQueryClient } from '@/shared/config/query';
import { contentSecurityPolicy, securityHeaders } from '@/shared/config/security';
import { site } from '@/shared/config/site';
import { structuredData } from '@/shared/lib/structured-data';
import { redact } from '@/shared/telemetry/redact';

describe('configuration and shared policies', () => {
  it('names the desktop and office manuals in the site metadata', () => {
    for (const product of ['Saika Lane', 'Saika Director', 'Saika Vista', 'Saika Node']) {
      expect(site.description).toContain(product);
    }
  });

  it('keeps the site name once and advertises the feed alongside each canonical URL', () => {
    const home = pageMetadata(site.name, site.description, '/');
    const chapter = pageMetadata('導入と接続', '接続の手順', '/getting-started/');
    expect(home.title).toEqual({ absolute: site.name });
    expect(chapter.title).toBe('導入と接続');
    for (const [page, path] of [
      [home, '/'],
      [chapter, '/getting-started/'],
    ] as const) {
      expect(page.alternates).toEqual({
        canonical: `${site.url}${path}`,
        types: { 'application/rss+xml': `${site.url}/rss.xml` },
      });
    }
  });

  function manualWorkspace() {
    const cwd = mkdtempSync(join(tmpdir(), 'saika-manual-'));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    // Use the content:new runner even when Stryker places this project under node_modules.
    const cli = fileURLToPath(import.meta.resolve('tsx/cli'));
    const create = (slug: string, title: string) =>
      spawnSync(process.execPath, [cli, resolve('scripts/create-document.ts'), slug, title], { cwd, encoding: 'utf8' });
    return { cwd, create };
  }

  it.each([
    ['vista/settings', 'Display settings'],
    ['node/enrollment', '受付登録'],
  ])('creates %s and refuses to overwrite it', (slug, title) => {
    const { cwd, create } = manualWorkspace();
    expect(create(slug, title).status).toBe(0);
    const filename = join(cwd, `${slug}.md`);
    const original = readFileSync(filename, 'utf8');
    expect(original).toContain(`# ${title}`);
    expect(create(slug, 'Replacement').status).not.toBe(0);
    expect(readFileSync(filename, 'utf8')).toEqual(original);
  });

  it('rejects nested paths when creating manuals', () => {
    const { cwd, create } = manualWorkspace();
    expect(create('vista/../settings', 'Settings').status).not.toBe(0);
    expect(existsSync(join(cwd, 'settings.md'))).toBe(false);
  });

  it('rejects invalid or inconsistent settings without exposing secret values', () => {
    expect.assertions(8);
    expect(() =>
      parseEnvironment(publicEnvSchema, { NEXT_PUBLIC_SITE_URL: 'https://name:secret@example.test' }),
    ).toThrow(/SITE_URL/);
    expect(() =>
      parseEnvironment(publicEnvSchema, {
        NEXT_PUBLIC_SITE_URL: 'https://example.test/docs',
        NEXT_PUBLIC_BASE_PATH: '/other',
      }),
    ).toThrow(/BASE_PATH/);
    expect(() => parseEnvironment(serverEnvSchema, { AXIOM_TOKEN: 'sensitive-token' })).toThrow(/AXIOM_TOKEN/);
    try {
      parseEnvironment(serverEnvSchema, { AXIOM_TOKEN: 'sensitive-token' });
    } catch (error) {
      expect(String(error)).not.toContain('sensitive-token');
    }
    expect(
      serverEnvSchema.safeParse({
        DOCS_OUTPUT: 'export',
        DOCS_PREVIEW_AUTH: '1',
        PREVIEW_AUTH_USER: 'u',
        PREVIEW_AUTH_PASSWORD: 'p',
      }).success,
    ).toBe(false);
    expect(serverEnvSchema.safeParse({ DOCS_PREVIEW_AUTH: '1' }).success).toBe(false);
    expect(publicEnvSchema.safeParse({ NEXT_PUBLIC_BASE_PATH: '//bad' }).success).toBe(false);
    expect(publicEnvSchema.parse({}).NEXT_PUBLIC_WEB_VITALS).toBe(false);
  });
  it('accepts only unambiguous HTTPS destinations in browser reporting settings', () => {
    const report = 'https://errors.example.test/api/1/security/?sentry_key=public&environment=test';
    expect(serverEnvSchema.parse({ SENTRY_CSP_REPORT_URI: report }).SENTRY_CSP_REPORT_URI).toBe(report);
    const largestPort = 'https://errors.example.test:65535/csp';
    expect(serverEnvSchema.parse({ SENTRY_CSP_REPORT_URI: largestPort }).SENTRY_CSP_REPORT_URI).toBe(largestPort);
    for (const value of [
      'http://errors.example.test/csp',
      'https://errors.example.test:65536/csp',
      'file:///tmp/report',
      'https://private:secret@errors.example.test/1',
      'https://errors.example.test/csp;more',
      'https://errors.example.test/a,b',
      'https://errors.example.test/a b',
      'https://errors.example.test/a\nb',
      'https://errors.example.test/csp#fragment',
      'https://*.example.test/1',
      'https://errors.example.test\\a',
      'https://errors.example.test/%zz',
    ]) {
      expect(serverEnvSchema.safeParse({ SENTRY_CSP_REPORT_URI: value }).success).toBe(false);
      expect(publicEnvSchema.safeParse({ NEXT_PUBLIC_SENTRY_DSN: value }).success).toBe(false);
    }
    const dsn = 'https://public@errors.example.test/1';
    expect(publicEnvSchema.safeParse({ NEXT_PUBLIC_SENTRY_DSN: dsn }).success).toBe(true);
    expect(
      publicEnvSchema.safeParse({ NEXT_PUBLIC_SENTRY_DSN: 'https://public@errors.example.test:65536/1' }).success,
    ).toBe(false);
    expect(serverEnvSchema.safeParse({ SENTRY_CSP_REPORT_URI: dsn }).success).toBe(false);
    expect(() =>
      parseEnvironment(serverEnvSchema, { SENTRY_CSP_REPORT_URI: 'https://private:secret@errors.example.test/1' }),
    ).toThrow(/^Environment validation failed: SENTRY_CSP_REPORT_URI: (?!.*secret)/);
  });

  it('rejects ambiguous site locations, build identifiers and remote image hosts', () => {
    for (const value of [
      'invalid',
      'https://example.test/?',
      'https://example.test/#',
      'https://example.test/../',
      'https://example.test/\n',
    ]) {
      expect(publicEnvSchema.safeParse({ NEXT_PUBLIC_SITE_URL: value }).success).toBe(false);
    }
    for (const value of ['..', '../other', 'a/b', 'test\n', 'other\\name']) {
      expect(publicEnvSchema.safeParse({ NEXT_PUBLIC_RELEASE: value }).success).toBe(false);
    }
    expect(publicEnvSchema.safeParse({ NEXT_PUBLIC_RELEASE: 'docs@1.2.3+build-42' }).success).toBe(true);
    for (const value of [
      '*.example.test',
      'bad..example.test',
      '-example.test',
      'example.test:80',
      'a'.repeat(64) + '.example.test',
    ]) {
      expect(serverEnvSchema.safeParse({ DOCS_IMAGE_HOSTS: value }).success).toBe(false);
    }
  });

  it('requires usable preview credentials with an unambiguous Basic username', () => {
    const auth = { DOCS_PREVIEW_AUTH: '1', PREVIEW_AUTH_USER: 'operator', PREVIEW_AUTH_PASSWORD: 'a:b' };
    expect(serverEnvSchema.safeParse(auth).success).toBe(true);
    for (const value of ['a:b', '  ', 'a\rb'])
      expect(serverEnvSchema.safeParse({ ...auth, PREVIEW_AUTH_USER: value }).success).toBe(false);
    for (const value of ['  ', 'a\nb'])
      expect(serverEnvSchema.safeParse({ ...auth, PREVIEW_AUTH_PASSWORD: value }).success).toBe(false);
  });

  it('defaults to production CSP and adds HTTPS-only HSTS, with opt-in integration origins', () => {
    const server = serverEnvSchema.parse({});
    const headers = Object.fromEntries(
      securityHeaders(publicEnvSchema.parse({ NEXT_PUBLIC_SITE_URL: 'https://example.test' }), server).map(
        ({ key, value }) => [key, value],
      ),
    );
    expect(headers['Strict-Transport-Security']).toContain('max-age=');
    expect(headers['Content-Security-Policy']).toContain("object-src 'none'");
    expect(headers['Content-Security-Policy']).not.toContain("'unsafe-eval'");
    expect(headers['Content-Security-Policy']).not.toContain('google-analytics');
    const local = securityHeaders(publicEnvSchema.parse({}), server, true);
    expect(local.some(({ key }) => key === 'Strict-Transport-Security')).toBe(false);
  });
  it('masks credentials and escapes executable structured data', () => {
    expect(redact({ authorization: 'Bearer key', nested: { password: 'p', harmless: 2 }, token: 't' })).toEqual({
      authorization: '[redacted]',
      nested: { password: '[redacted]', harmless: 2 },
      token: '[redacted]',
    });
    expect(structuredData({ title: '</script><script>alert(1)</script>' })).not.toContain('<');
  });
  it('caches queries', () => {
    const client = createQueryClient();
    expect(client.getDefaultOptions().queries?.staleTime).toBeGreaterThan(0);
    client.clear();
  });
});

describe('security header contract', () => {
  const headers = (client: Record<string, string> = {}, server: Record<string, string> = {}, development = false) =>
    Object.fromEntries(
      securityHeaders(publicEnvSchema.parse(client), serverEnvSchema.parse(server), development).map(
        ({ key, value }) => [key, value],
      ),
    );

  it('publishes the complete default browser policy without integration origins', () => {
    expect(headers()).toEqual({
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; script-src-attr 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'X-DNS-Prefetch-Control': 'on',
    });
    expect(headers({ NEXT_PUBLIC_SITE_URL: 'https://example.test' })['Strict-Transport-Security']).toBe(
      'max-age=31536000',
    );
  });

  it('allows inline scripts on static pages only by hash and omits directives a meta element cannot carry', () => {
    expect(
      contentSecurityPolicy(
        publicEnvSchema.parse({}),
        serverEnvSchema.parse({ SENTRY_CSP_REPORT_URI: 'https://errors.example.test/csp' }),
        { scriptHashes: ["'sha256-one'", "'sha256-two'"] },
      ),
    ).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'sha256-one' 'sha256-two'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; script-src-attr 'none'; report-to csp-endpoint",
    );
  });

  it('permits development connections only in development', () => {
    const csp = headers({}, {}, true)['Content-Security-Policy'];
    expect(csp).toContain("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' 'unsafe-eval';");
    expect(csp).toContain("connect-src 'self' ws: wss:;");
  });

  it('scopes telemetry, image hosts and report delivery to configured endpoints', () => {
    const result = headers(
      {
        NEXT_PUBLIC_SENTRY_DSN: 'https://public@errors.example.test/1',
        NEXT_PUBLIC_GTM_ID: 'GTM-ABCDE',
        NEXT_PUBLIC_CLARITY_ID: 'abc123',
      },
      {
        DOCS_IMAGE_HOSTS: 'images.example.test,cdn.example.test',
        SENTRY_CSP_REPORT_URI: 'https://errors.example.test/csp',
      },
    );
    expect(result['Content-Security-Policy']).toContain(
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://www.googletagmanager.com https://www.clarity.ms https://scripts.clarity.ms;",
    );
    expect(result['Content-Security-Policy']).toContain(
      "connect-src 'self' https://errors.example.test https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://*.clarity.ms;",
    );
    expect(result['Content-Security-Policy']).toContain(
      "img-src 'self' data: blob: https://images.example.test https://cdn.example.test https://www.googletagmanager.com https://*.google-analytics.com https://*.clarity.ms https://c.bing.com;",
    );
    expect(result['Content-Security-Policy']).toMatch(
      /; report-uri https:\/\/errors\.example\.test\/csp; report-to csp-endpoint$/,
    );
    expect(JSON.parse(result['Report-To']!)).toEqual({
      group: 'csp-endpoint',
      max_age: 10886400,
      endpoints: [{ url: 'https://errors.example.test/csp' }],
    });
  });
});
