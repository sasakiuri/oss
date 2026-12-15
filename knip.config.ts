// SPDX-License-Identifier: MIT
import type { KnipConfig } from "knip";

const config: KnipConfig = {
  workspaces: {
    "packages/repo-tooling": {
      // The Vitest adapter resolves this plugin from the selected upstream profile.
      ignoreDependencies: ["@vitejs/plugin-react"],
    },
    "packages/nilay-news": {
      entry: [
        "src/local-worker.ts",
        "src/feed-worker.ts",
        "public/app.js",
        "scripts/*.ts",
        "tests/**/*.test.ts",
        "tests/runtime/fixture.ts",
        "tests/browser/server.ts", // Started by Playwright via its webServer command.
        "tests/browser/fixture.ts", // Bundled by the isolated browser server.
      ],
    },
    "packages/nilay-about": {
      // The service workers are registered by URL, which knip cannot follow.
      entry: [
        "__tests__/e2e/**/*.spec.ts",
        "playwright.config.ts",
        "public/labs-sw.js",
        "public/labs-push-sw.js",
      ],
      playwright: false,
    },
    "packages/nilay-knowledge": {
      // Preserve the imported site's reusable UI primitives and dependency baseline.
      entry: ["components/ui/**/*.{ts,tsx}"],
      ignoreDependencies: [
        // Textlint loads these filters from configuration.
        "textlint-filter-rule-comments",
        "textlint-filter-rule-node-types",
        "@radix-ui/react-accordion",
        "@radix-ui/react-dropdown-menu",
        "@radix-ui/react-navigation-menu",
      ],
    },
    ".": {
      entry: ["*.config.{js,mjs,cjs,ts}"],
      ignoreDependencies: [
        "textlint-rule-*", // Textlint loads rules from configuration.
        "vitest", // Coverage checks resolve each workspace's own Vitest version.
      ],
      project: ["*.{js,mjs,cjs,ts}"],
    },
    "packages/saika-docs": {
      entry: [
        "src/app/**/{page,route}.server.{ts,tsx}",
        "src/proxy.server.ts",
        "tests/{e2e,offline}/**/*.spec.ts",
        "tests/load/docs.js", // Executed by the k6 runtime.
        "playwright.*.config.ts",
        "vitest.mutation.config.ts",
        "playwright.config.ts",
        "scripts/**/*.{ts,mjs}",
        // Type declarations that TypeScript reads for the plain Node helper scripts.
        "scripts/**/*.d.mts",
        "test-runner-jest.config.cjs",
      ],
      // Independent Playwright installations can conflict when evaluated in Knip's process.
      playwright: false,
      // Textlint loads these rule and dictionary modules by configuration, not static imports.
      ignoreDependencies: [
        "textlint-rule-*",
        "sudachi-synonyms-dictionary",
        "k6",
      ],
    },
    "packages/saika-lane": {
      entry: [
        "src/main/main.ts",
        "src/preload/preload.ts",
        "src/renderer/print.tsx",
      ],
      project: ["src/**/*.{ts,tsx}"],
    },
    "packages/saika-vista": {
      entry: [
        "src/main/main.ts",
        "src/preload/preload.ts",
        "src/renderer/main.tsx",
        "e2e/**/*.spec.ts",
      ],
      project: ["src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"],
    },
    "packages/saika-director": {
      entry: [
        "src/main/main.ts",
        "src/preload/preload.ts",
        "src/renderer/board.tsx",
      ],
      project: ["src/**/*.{ts,tsx}", "tests/**/*.{ts,tsx}"],
      // The receipt and ballot desk tests create their certificates with the system OpenSSL executable.
      ignoreBinaries: ["openssl"],
    },
    "packages/saika-node": {
      // Operators start these command-line tools by path (see the package README).
      entry: [
        "src/{archive,book-status-display,enrollment,exhibition-timing,main,office-closeout,office-update}.mjs",
        "src/{official-result-export,publication-source,publication-status,receipt-coverage-desk}.mjs",
        "src/{receipt-evidence,recovery-drill,result-candidate-desk,retire-writer,schedule-desk}.mjs",
        "src/{score-replay,score-replay-desk,simulator-registry,solo,source-retention}.mjs",
        "src/{sqlite-build-check,venue-authority-witness,venue-recovery,venue-results-desk}.mjs",
        "src/venue-sync/status.mjs",
      ],
      // The tools are also libraries, so report their unused exports too.
      includeEntryExports: true,
      // Enrollment and TLS tests use the system OpenSSL executable.
      ignoreBinaries: ["openssl"],
    },
    "packages/saika-rules": {
      entry: ["vitest.mutation.config.ts"],
    },
    "packages/saika-protocol": {
      entry: ["vitest.mutation.config.ts"],
    },
    "packages/eslint-config": {
      project: ["**/*.js"],
    },
    "packages/prettier-config": {
      project: ["**/*.js"],
    },
    "packages/stylelint-config": {
      project: ["**/*.js"],
    },
    "packages/typescript-config": {
      // The consuming application supplies this TypeScript language service plugin.
      ignoreUnresolved: ["^next$"],
      entry: ["*.json"],
      project: ["**/*.json"],
    },
  },
  ignoreIssues: {
    // Public module exports and test entry points.
    "packages/saika-lane/src/**/index.ts": ["exports"],
  },
  ignoreBinaries: ["playwright", "pdfinfo", "pdftotext"],
  ignoreDependencies: [
    // Native addon dynamically loaded by serialport at runtime
    "@serialport/bindings-cpp",
    // Stylelint shared configs loaded via "extends", not direct import
    "stylelint-config-recess-order",
    "stylelint-config-standard",
    "stylelint-config-standard-scss",
    // E2E test helper, used in e2e tests outside src/
    "electron-playwright-helpers",
    // ESLint import resolver used in eslint config, not directly imported
    "eslint-import-resolver-typescript",
  ],
  ignoreExportsUsedInFile: true,
  exclude: ["types"],
};

export default config;
