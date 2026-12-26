# @sasakiuri/oss

[![CI](https://github.com/sasakiuri/oss/actions/workflows/ci.yml/badge.svg?event=pull_request)](https://github.com/sasakiuri/oss/actions/workflows/ci.yml) [![License: Apache-2.0 / MIT](https://img.shields.io/badge/License-Apache--2.0%20%2F%20MIT-blue.svg)](#license) [![codecov](https://codecov.io/gh/sasakiuri/oss/branch/1.x/graph/badge.svg)](https://codecov.io/gh/sasakiuri/oss) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/sasakiuri/oss/badge)](https://scorecard.dev/viewer/?uri=github.com/sasakiuri/oss)

Open-source monorepo for **Saika** shooting-sports apps and documentation,
**Nilay** websites and news management, and shared libraries and tooling.

Saika Lane connects to electronic targets over USB/serial to display shots, calculate
scores and save session records. Saika Director manages competitions, assigns athletes
and controls Lane timing over MQTT. Saika Vista displays targets, scores and standings
on venue monitors, with local and remote screens managed from one operator PC.

## Packages

| Package                                                       | Description                                                                          |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [`@sasakiuri/nilay-about`](packages/nilay-about/)             | Nilay's service website and Labs tools                                               |
| [`@sasakiuri/nilay-knowledge`](packages/nilay-knowledge/)     | Shooting and hunting information website                                             |
| [`@sasakiuri/nilay-news`](packages/nilay-news/)               | Japanese news collection, review, and publishing through Buffer                      |
| [`@sasakiuri/saika-lane`](packages/saika-lane/)               | Electronic target display system (Electron + React + TypeScript)                     |
| [`@sasakiuri/saika-director`](packages/saika-director/)       | MQTT competition controller (Electron + React + TypeScript)                          |
| [`@sasakiuri/saika-vista`](packages/saika-vista/)             | Offline spectator screens and multi-PC display management                            |
| [`@sasakiuri/saika-docs`](packages/saika-docs/)               | Japanese manuals and documentation site                                              |
| [`@sasakiuri/saika-protocol`](packages/saika-protocol/)       | Shared MQTT schemas, message types, and topic builders                               |
| [`@sasakiuri/saika-ipc`](packages/saika-ipc/)                 | Typed IPC contracts and bridges shared by Lane and Director (private workspace)      |
| [`@sasakiuri/saika-platform`](packages/saika-platform/)       | Electron main-process parts shared by Lane, Director and Vista (private workspace)   |
| [`@sasakiuri/saika-rules`](packages/saika-rules/)             | Versioned competition rules and capability validation                                |
| [`@sasakiuri/saika-updater`](packages/saika-updater/)         | Shared application update state and installer coordination                           |
| `@sasakiuri/eslint-config`                                    | Shared ESLint configuration                                                          |
| [`@sasakiuri/lighthouse-config`](packages/lighthouse-config/) | Shared Lighthouse CI configuration                                                   |
| `@sasakiuri/prettier-config`                                  | Shared Prettier configuration                                                        |
| `@sasakiuri/stylelint-config`                                 | Shared Stylelint configuration                                                       |
| [`@sasakiuri/repo-tooling`](packages/repo-tooling/)           | Checkout tooling and quality policies for companion repositories (private workspace) |
| `@sasakiuri/typescript-config`                                | Shared TypeScript configuration                                                      |

Lane, Director, Vista, and Docs share a version. A single `v<version>` tag builds the
three desktop applications, and one GitHub Release contains their installers and
versioned documentation source. Shared configuration packages are versioned separately.

## Quick Start

### Prerequisites

- **Node.js** 24.16.0 ([Volta](https://volta.sh/) recommended)
- **npm** 11.21.2

### Setup

```bash
# Clone the repository
git clone https://github.com/sasakiuri/oss.git
cd oss

# Install dependencies
npm ci

# Start development
npm run dev

# Build all packages
npm run build

# Build native modules for Node.js and run tests
npm rebuild better-sqlite3
npm test

# Restore native modules for Electron development and E2E tests
npm run postinstall

# Run repository checks or the full local quality suite
npm run check
npm run qa

# Restore native modules for Electron after the full quality suite
npm run postinstall

# Lint and fix
npm run lint
npm run fix
```

Run `npm run postinstall` after tests or `npm run qa`, even if either fails,
before returning to Electron development or E2E tests. See
[Contributing](CONTRIBUTING.md#repository-checks) for what the checks cover.

## Documentation

Hosted CI is optional for all merges into `1.x`. The `ci.yml` workflow waits
for owner approval on each PR to `1.x`. You can merge without approving it. Scheduled runs
are disabled. Start `periodic.yml` manually for periodic scans with one approval.
For parallel work, use separate task branches and one integrator. The owner can
push a locally verified batch directly to `1.x`. An optional integration branch
allows squash merges without hosted CI and an optional full suite on the final PR.
Run **Mainline services** manually on `1.x` for published site and security checks.
Run `npm run test:changed` locally and approve full CI on the release commit.
News deployment and Knowledge verification are manual on `1.x`.
See the [branch strategy](CONTRIBUTING.md#branch-strategy).
If approval is rejected, only aggregate jobs start runners to report failure.

- [Saika Lane README](packages/saika-lane/) -- detailed setup, architecture, and usage
- [Saika Director README](packages/saika-director/) -- Director setup and MQTT control workflow
- [Saika Vista README](packages/saika-vista/) -- spectator screen setup and operation
- [Saika Docs](packages/saika-docs/) -- manuals and technical documentation; run
  `npm run dev --workspace=@sasakiuri/saika-docs` and open `http://localhost:5175`
- [Contributing Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

## License

Starting with Saika v0.5.0, the applications, documentation, Saika Node and
shared Saika libraries use the [Apache License, Version 2.0](packages/saika-docs/LICENSE).
Earlier releases keep their original licenses. Files marked MIT and the Lane
shot recording retain their MIT terms. See each package's LICENSE and third-party notices.

The [MIT License](LICENSE) applies to the rest of the repository unless a
package or file specifies other terms. Copyright (c) 2026 sasakiuri.

## Nilay Knowledge

[Nilay Knowledge](packages/nilay-knowledge/README.md) is the website at
<https://knowledge.nilay.jp>, maintained as `@sasakiuri/nilay-knowledge`.

## Nilay About

[Nilay About](packages/nilay-about/README.md) introduces Nilay's services and is
maintained as `@sasakiuri/nilay-about`. Run
`npm run dev --workspace=@sasakiuri/nilay-about` to start the development server at
`http://localhost:3001`.

## Nilay News

[Nilay News](packages/nilay-news/README.md) collects Japanese news from RSS,
public comments, and government bills for manual review, optional Jev triage,
and posting to X through Buffer. It runs on Cloudflare Workers with D1 storage
and Cloudflare Access authentication. The package README covers local development.
