// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

// Configure Zod before constructing any browser schema. Even its caught
// capability check for dynamic code reports a violation under our script policy.
if (typeof window !== 'undefined') z.config({ jitless: true });

const optionalText = z.preprocess((value) => (value === '' ? undefined : value), z.string().optional());
const hostname = z.hostname();
function webUrl(value: string): URL | undefined {
  // Check the literal URL first. Parsing can silently strip whitespace and normalize backslashes.
  if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\\p{Cc}]/u.test(value)) return;
  try {
    const url = new URL(value);
    return hostname.safeParse(url.hostname).success || url.hostname.startsWith('[') ? url : undefined;
  } catch {
    return;
  }
}

function reportingUrl(kind: 'dsn' | 'report') {
  return z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .refine((value) => {
        // A report URI is also a single CSP token. Keep separators out of the header value.
        if (/[^!-~]|[;,#"'<>]|%(?![a-f0-9]{2})/i.test(value)) return false;
        const url = webUrl(value);
        if (!url || url.protocol !== 'https:' || url.password) return false;
        if (kind === 'dsn') return !!url.username && /\/\d+\/?$/.test(url.pathname);
        return !url.username && !value.split('/')[2]?.includes('@');
      }, 'Use a public HTTPS reporting URL without passwords or header separators')
      .optional(),
  );
}
const flag = z
  .enum(['0', '1'])
  .default('0')
  .transform((value) => value === '1');
const ratio = z.preprocess((value) => (value === '' ? undefined : value), z.coerce.number().min(0).max(1).default(0));

export const publicEnvSchema = z
  .object({
    NEXT_PUBLIC_SITE_URL: z.string().default('http://localhost:5175'),
    NEXT_PUBLIC_BASE_PATH: z
      .string()
      .default('')
      .refine(
        (value) => value === '' || (/^\/[a-zA-Z0-9/_-]+$/.test(value) && !value.endsWith('/') && !value.includes('//')),
        'Use an absolute path without a trailing slash',
      ),
    NEXT_PUBLIC_SENTRY_DSN: reportingUrl('dsn'),
    NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: ratio,
    NEXT_PUBLIC_SENTRY_REPLAY_SAMPLE_RATE: ratio,
    NEXT_PUBLIC_SENTRY_REPLAY_ERROR_SAMPLE_RATE: ratio,
    NEXT_PUBLIC_RELEASE: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^[a-zA-Z0-9_@+-][a-zA-Z0-9_@+.-]*$/)
        .optional(),
    ),
    NEXT_PUBLIC_APP_ENV: z.enum(['development', 'preview', 'production']).default('development'),
    NEXT_PUBLIC_GTM_ID: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^GTM-[A-Z0-9]+$/)
        .optional(),
    ),
    NEXT_PUBLIC_CLARITY_ID: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .string()
        .regex(/^[a-zA-Z0-9]+$/)
        .optional(),
    ),
    NEXT_PUBLIC_WEB_VITALS: flag,
    NEXT_PUBLIC_DEV_AXE: flag,
  })
  .superRefine((value, context) => {
    const url = webUrl(value.NEXT_PUBLIC_SITE_URL);
    if (!url || !/^https?:\/\/[^/@?#]+(?:\/[a-zA-Z0-9/_-]*)?$/i.test(value.NEXT_PUBLIC_SITE_URL)) {
      context.addIssue({
        code: 'custom',
        path: ['NEXT_PUBLIC_SITE_URL'],
        message: 'Use an HTTP(S) site URL without credentials, query or fragment',
      });
      return;
    }
    const path = url.pathname.replace(/\/$/, '');
    if (path && path !== value.NEXT_PUBLIC_BASE_PATH)
      context.addIssue({ code: 'custom', path: ['NEXT_PUBLIC_BASE_PATH'], message: 'Must match the site URL path' });
  });

export const serverEnvSchema = z
  .object({
    DOCS_OUTPUT: z.enum(['server', 'export', 'standalone']).default('server'),
    DOCS_SOURCE_REF: z.string().min(1).default('1.x'),
    DOCS_SOFT_BREAKS: flag,
    DOCS_IMAGE_HOSTS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((host) => host.trim())
          .filter(Boolean),
      )
      .pipe(z.array(hostname.toLowerCase())),
    SENTRY_ORG: optionalText,
    SENTRY_PROJECT: optionalText,
    SENTRY_AUTH_TOKEN: optionalText,
    SENTRY_CSP_REPORT_URI: reportingUrl('report'),
    AXIOM_TOKEN: optionalText,
    AXIOM_DATASET: optionalText,
    PREVIEW_AUTH_USER: optionalText,
    PREVIEW_AUTH_PASSWORD: optionalText,
    DOCS_PREVIEW_AUTH: flag,
  })
  .superRefine((value, context) => {
    if (Boolean(value.AXIOM_TOKEN) !== Boolean(value.AXIOM_DATASET))
      context.addIssue({
        code: 'custom',
        path: ['AXIOM_TOKEN'],
        message: 'Configure both AXIOM_TOKEN and AXIOM_DATASET',
      });
    if (
      value.DOCS_PREVIEW_AUTH &&
      (!value.PREVIEW_AUTH_USER?.trim() ||
        /[:\p{Cc}]/u.test(value.PREVIEW_AUTH_USER) ||
        !value.PREVIEW_AUTH_PASSWORD?.trim() ||
        /\p{Cc}/u.test(value.PREVIEW_AUTH_PASSWORD))
    )
      context.addIssue({
        code: 'custom',
        path: ['DOCS_PREVIEW_AUTH'],
        message: 'Use nonblank Basic credentials without control characters or a colon in the username',
      });
    if (value.DOCS_OUTPUT === 'export' && value.DOCS_PREVIEW_AUTH)
      context.addIssue({
        code: 'custom',
        path: ['DOCS_PREVIEW_AUTH'],
        message: 'Use hosting authentication for a static export',
      });
  });

export function parseEnvironment<T>(schema: z.ZodType<T>, values: Record<string, unknown>): T {
  const result = schema.safeParse(values);
  if (!result.success)
    throw new Error(
      `Environment validation failed: ${result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    );
  return result.data;
}

// Next replaces each literal NEXT_PUBLIC reference at build time. Never pass process.env to client code.
export const publicEnv = parseEnvironment(publicEnvSchema, {
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_BASE_PATH: process.env.NEXT_PUBLIC_BASE_PATH,
  NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
  NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE,
  NEXT_PUBLIC_SENTRY_REPLAY_SAMPLE_RATE: process.env.NEXT_PUBLIC_SENTRY_REPLAY_SAMPLE_RATE,
  NEXT_PUBLIC_SENTRY_REPLAY_ERROR_SAMPLE_RATE: process.env.NEXT_PUBLIC_SENTRY_REPLAY_ERROR_SAMPLE_RATE,
  NEXT_PUBLIC_RELEASE: process.env.NEXT_PUBLIC_RELEASE,
  NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV,
  NEXT_PUBLIC_GTM_ID: process.env.NEXT_PUBLIC_GTM_ID,
  NEXT_PUBLIC_CLARITY_ID: process.env.NEXT_PUBLIC_CLARITY_ID,
  NEXT_PUBLIC_WEB_VITALS: process.env.NEXT_PUBLIC_WEB_VITALS,
  NEXT_PUBLIC_DEV_AXE: process.env.NEXT_PUBLIC_DEV_AXE,
});

export function readServerEnv() {
  return parseEnvironment(serverEnvSchema, process.env);
}
