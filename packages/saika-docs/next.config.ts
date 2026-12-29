// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from 'node:fs';

import withBundleAnalyzer from '@next/bundle-analyzer';
import { withSentryConfig } from '@sentry/nextjs';
import type { NextConfig } from 'next';
import { PHASE_PRODUCTION_SERVER } from 'next/constants';

import { publicEnv, readServerEnv } from './src/shared/config/env';
import { securityHeaders } from './src/shared/config/security';

const env = readServerEnv();
const isExport = env.DOCS_OUTPUT === 'export';
if (isExport && publicEnv.NEXT_PUBLIC_WEB_VITALS)
  throw new Error('NEXT_PUBLIC_WEB_VITALS requires server or standalone output');
const nextConfig: NextConfig = {
  agentRules: false,
  typedRoutes: true,
  reactCompiler: true,
  generateBuildId: async () => publicEnv.NEXT_PUBLIC_RELEASE ?? 'saika-docs',
  output: isExport ? 'export' : env.DOCS_OUTPUT === 'standalone' ? 'standalone' : undefined,
  pageExtensions: isExport ? ['tsx', 'ts'] : ['tsx', 'ts', 'server.ts', 'server.tsx'],
  trailingSlash: true,
  basePath: publicEnv.NEXT_PUBLIC_BASE_PATH,
  allowedDevOrigins: ['localhost', '127.0.0.1', 'saika.localhost'],
  poweredByHeader: false,
  reactStrictMode: true,
  experimental: { cpus: 4 },
  images: {
    unoptimized: isExport,
    remotePatterns: env.DOCS_IMAGE_HOSTS.map((hostname) => ({ protocol: 'https', hostname, port: '' })),
    maximumRedirects: 0,
    formats: ['image/avif', 'image/webp'],
    deviceSizes: [375, 640, 768, 1024, 1280, 1920],
    imageSizes: [32, 64, 128, 256, 384],
  },
  serverExternalPackages: ['isomorphic-dompurify'],
  headers: isExport
    ? undefined
    : async () => [
        {
          source: '/:path*',
          headers: securityHeaders(publicEnv, env, process.env.NODE_ENV === 'development'),
        },
      ],
};

const config = withBundleAnalyzer({ enabled: process.env.ANALYZE === 'true', openAnalyzer: false })(nextConfig);
const configured = publicEnv.NEXT_PUBLIC_SENTRY_DSN
  ? withSentryConfig(config, {
      org: env.SENTRY_ORG,
      project: env.SENTRY_PROJECT,
      authToken: env.SENTRY_AUTH_TOKEN,
      silent: !process.env.CI,
      telemetry: false,
      webpack: { treeshake: { removeDebugLogging: true } },
      widenClientFileUpload: true,
      tunnelRoute: isExport ? undefined : '/monitoring',
      automaticVercelMonitors: true,
      sourcemaps: { disable: !env.SENTRY_AUTH_TOKEN, deleteSourcemapsAfterUpload: true },
    })
  : config;

export default function docsConfig(phase: string) {
  if (phase === PHASE_PRODUCTION_SERVER) {
    // Both builds write .next. Changing DOCS_OUTPUT at startup cannot restore the omitted proxy.
    const directory = new URL('./.next/', import.meta.url);
    const build = JSON.parse(readFileSync(new URL('required-server-files.json', directory), 'utf8')) as {
      config?: NextConfig;
    };
    const { pageExtensions, output } = build.config ?? {};
    if (output === 'export' || !Array.isArray(pageExtensions) || !pageExtensions.includes('server.ts')) {
      throw new Error('Run npm run build before next start. Static exports have no preview authentication proxy.');
    }

    // Next uses this entry to decide whether to load the Node.js proxy.
    const routes = JSON.parse(readFileSync(new URL('server/functions-config-manifest.json', directory), 'utf8')) as {
      functions?: Record<string, { runtime?: string }>;
    };
    if (
      routes.functions?.['/_middleware']?.runtime !== 'nodejs' ||
      !existsSync(new URL('server/middleware.js', directory))
    ) {
      throw new Error('Run npm run build before next start. Missing preview authentication proxy.');
    }
  }
  return configured;
}
