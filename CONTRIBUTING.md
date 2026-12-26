# Contributing

Development setup, code conventions, checks, and contribution workflow for the Saika repository.

## Development Setup

### Prerequisites

- **Node.js** 24.16.0 ([Volta](https://volta.sh/) recommended)
- **npm** 11.21.2
- For `saika-lane`: Visual Studio Build Tools with "Desktop development with C++" workload (required for native modules like `serialport`)
- Shell scripts in `scripts/` require **Bash** (Linux / macOS / WSL)

### Getting Started

```bash
git clone https://github.com/sasakiuri/oss.git
cd oss
npm ci
npx turbo dev
```

The root install hook rebuilds the shared Electron native modules once, after
workspace installation. Run dependency installation from the repository root.

## Development Workflow

### Repository Checks

Run these commands from the root with the pinned Node.js and npm versions:

```bash
npm run check # Types, lint, architecture, contracts, dependencies, and licenses
(
  set -e
  trap 'npm run postinstall' EXIT
  npm rebuild better-sqlite3
  npm run qa  # Also builds, runs coverage and tooling tests, checks sizes, and audits dependencies
)
```

`make check` and `make qa` invoke the same commands. `make qa-docs` retains the
Docs-only checks. The other Make setup and development targets serve Saika Docs.

Lane and Director unit tests use the Node.js build of `better-sqlite3`. The
subshell restores the Electron build afterward, even if a check fails. `qa` also
rebuilds the module before coverage. To run only coverage, replace `npm run qa`
in the subshell with `npm run test:coverage`. This uses the same package test selection as CI, includes
Docs, reads current workspace manifests, and runs ordinary tests for packages
without coverage scripts. `npm run test:tooling` checks repository and Docs tools.
Local coverage uses two Vitest workers by default. Set `VITEST_MAX_WORKERS` to
override this limit.

Browser tests, mutation tests, and Docker-based infrastructure checks retain
their dedicated commands and CI jobs; `qa` does not run those suites.

The optional `security:snyk` command in Saika Docs expects the standalone
[Snyk CLI](https://docs.snyk.io/developer-tools/snyk-cli/install-or-update-the-snyk-cli)
on your PATH. The workspace no longer installs the npm wrapper.

### Documentation Site

Saika Docs renders the Japanese Markdown manuals with Next.js App Router.

```bash
npm run dev -w @sasakiuri/saika-docs
```

Open `http://localhost:5175`. Edit the original Markdown files; the content watcher
updates the catalog and checks document links. Keep relative links between documents.
See the [site development guide](docs/reference-nextjs.md) for builds, browser tests,
PDF output, hosting, and optional telemetry.

### Running Tests

Run unit tests from the root. The same rebuild and cleanup apply when you run
just the Lane or Director tests. Use the Electron build for desktop E2E tests.

```bash
(
  set -e
  trap 'npm run postinstall' EXIT
  npm rebuild better-sqlite3
  npm test
)
```

On machines with limited resources, replace `npm test` in the subshell with
`VITEST_MAX_WORKERS=2 npm test -- --env-mode=loose --concurrency=1`.
Turbo then runs one workspace at a time and passes the worker limit to Vitest.
Passing `--maxWorkers` to every test command would also send it to packages
that use the Node.js test runner.

Runtime coverage includes files not reached by tests. Each workspace defines
its own measured thresholds; keep those gates when updating test tooling.
Docs measures all `src` TypeScript except declarations and Storybook stories,
while retaining higher thresholds on its previously verified boundaries.
Storybook stories use the separate Storybook checks.
Reports include text, HTML, JSON, and a JSON summary.
In Vista's `tests/applicationFixtures.ts`, `tickOnce` starts a polling round and
prevents rescheduling. Use it to inspect pending requests, or use `pollOnce` to
wait for completion. `pausePolling` cancels the next round and waits for all
outstanding requests to settle.
Lane, Director, and Vista run main-process tests in Node.js and renderer tests in
jsdom. Lane and Director select the environment by Vitest project: tests under
`tests/unit/renderer/` run in the `renderer` project, all others in the Node.js
project (`main` in Lane, `node` in Director). In Lane renderer tests, `rendererShot`
from `tests/helpers/rendererShot.ts` checks the IPC shape, expects integer tenths
and derives the recording flag from the shot mode. For Lane MQTT tests,
`createMockMqttClient` in `tests/helpers/mockDependencies.ts` delivers
`emitConnect`, `emitDisconnect` and `emitMessage` to current listeners. Exercise
replay by publishing the initial state, then emitting a disconnect at a fixed
time and reconnecting.
In Lane renderer tests, `spyOnProgress` in `tests/helpers/progressActions.ts` tracks
the four competition actions and session mode changes. Check athlete target
selection separately. For connection settings, return the device list through
`api.usb.getDevicesByManufacturer` on the mock Electron API.
Director database tests take a migrated in-memory database from
`migratedDatabase()` in `tests/helpers/database.ts`, which runs the migrations once
per test file and returns an independent copy on each call. Director renderer tests
use `tests/helpers/renderer/mockServices.ts` for typed services. In the receipt and
ballot desk tests, use the feature's `fixtures.ts` to check successful responses
against the IPC schemas. The main process tests for those desks
run against a local HTTPS Node from `tests/helpers/fakeDeskNode.ts`, which creates
its certificates with OpenSSL.
Test Director observation callbacks through `MqttObservationRecorder` with typed
journal and event dependencies. Use the MQTT module test for callback registration
and delivery through a query handler.
Saika Node uses `node:test`; run its tests from the root
(`npm test --workspace=@sasakiuri/saika-node`) so the pinned Node.js is used. Its
HTTP tests start their own Node through `tests/support/node-harness.mjs`, and
`tests/support/meeting-world.mjs` prepares a meet with adopted rules and an
appointed official.

Saika Node checks JavaScript with JSDoc and per-file `// @ts-check` under its
non-strict `tsconfig.json`. Check changes against both the workspace compiler
and the root compiler from the repository root.

```bash
npm run typecheck --workspace=@sasakiuri/saika-node
node node_modules/typescript/bin/tsc --project packages/saika-node/tsconfig.json
```

Golden tests pin released values: MQTT topics and command actions in Protocol,
Lane error codes, settings parse results and migrated schema, Director digests and
migrated schema, Saika Node's ledger schema, self-hashed source digests and
per-permission access, Vista's saved documents and display PC requests
(`tests/vista-v1.json`), and Docs HTML. A failing golden test means a released contract changed;
update the expected value only when that change is intended.

Vitest and React Testing Library checks use the optional presets from
`@sasakiuri/eslint-config`. CI rejects focused or assertion-free tests, lint warnings, conditional assertions without
an explicit nonzero `expect.assertions(n)` count, and Playwright tests that
pass only after a retry. Fix asynchronous assertions and flaky behavior before
merging; a successful retry is useful diagnostic evidence.

PR CI checks for at least 90% coverage of changed executable lines within each
workspace's configured Vitest coverage scope. Generate `test:coverage` reports
at the checked-out revision, then run `npm run coverage:diff -- --base origin/1.x`.
The comparison uses committed changes from the merge base; uncommitted edits
are not included. Missing measurements for changed runtime files fail the check.
Workspaces without a `test:coverage` script are reported as outside its scope.
Saika Node measures coverage with the Node.js test runner, so its `test:coverage`
totals apply instead of the changed-line check.

Rules, Protocol, and Updater mutation-test their selected rules, communication
contracts, recovery, and update logic on Linux CI. Docs checks authentication,
HTTP helpers, and security configuration in its deep quality workflow.
Each requires a mutation score of at least 95%:

```bash
npm run test:mutation -w @sasakiuri/saika-rules
npm run test:mutation -w @sasakiuri/saika-protocol
npm run test:mutation -w @sasakiuri/saika-updater
npm run test:mutation -w @sasakiuri/saika-docs
```

Run `make lint-infra` (or `npm run lint:infra`) with Docker to check Shell,
Actions, Dockerfiles, and Actions security using the same pinned tool images as
CI. ShellCheck reports correctness diagnostics; zizmor fails on low or higher
severity findings. Narrow exceptions are documented at the affected operation.
For local k6 smoke or explicitly configured load tests, see
[the site development guide](docs/reference-nextjs.md#http-load-checks).

### CI Scope

Workflow runs require owner approval through the `ci-approval` environment before
runners start. Pull request checks share one approval in `ci.yml`, including
CodeQL, Gitleaks, dependency review, title validation, OSV, and test reports.
Only PRs targeting `1.x` request CI. All such PRs can merge without CI, even
when the run is waiting for approval or has failed. Review any failures before
merging. Closing a PR retires its CI through the same concurrency group
without starting a runner. A newer push replaces older runs for the same PR.
To run the checks, the owner reviews workflow changes, permissions and the
candidate commit, then approves the latest revision in Actions.
A manual `ci.yml` dispatch runs the release suite. PR runs cannot satisfy
the release requirement.
Reusable workflows inherit caller approval; direct manual runs request their own.
Scheduled Actions runs are disabled. To run CodeQL, the full OSV scan, Knowledge
content links, Docs deep quality, Stale Issues, and Lock Threads together, run
`gh workflow run periodic.yml --ref 1.x`, then approve `ci-approval` in Actions.
Run Scorecard manually with `gh workflow run scorecard.yml --ref 1.x` and
approve `ci-approval`. Docs monitoring remains separate. For Cache Cleanup,
run `gh workflow run cache-cleanup.yml --ref 1.x -f pr-number=123` for a closed PR.
If approval is rejected, only aggregate jobs start runners to report failure.
News deployment and Knowledge deployment verification are manual on `1.x`.
Use `gh workflow run news-deployment.yml --ref 1.x` only to deploy production.
For Knowledge, use the [production verification procedure](packages/nilay-knowledge/README.md#vercel-deployment).
After taking their serial lock, News deployment and Version reject older runs when a
newer run of the same workflow and branch exists, regardless of its conclusion.
After cancelling a newer run, rerun that newer run or start a new run to proceed.

Same-repository PRs are inside the trust boundary and can change workflow definitions
and requested permissions. Fork PR tokens are read-only, and CI skips Labeler and
Test Report for forks. Both write jobs require owner approval.

CI selects changed workspaces and their transitive dependents from the workspace
manifests, including development, peer, and optional dependencies. Package content
and assets also count as changes. For example, a Lane change tests Lane, while a
Protocol change also tests Lane, Director, Vista, and Saika Node. Turbo builds any prerequisites.

Electron changes retain build and unit tests on Linux and Windows.
Nilay Knowledge, About, and News use Linux for builds and tests, including when
shared changes also select Electron packages. Browser suites retain their browser
projects and shards on Linux. Other packages use Linux unless selected alongside
Electron applications. Knowledge and About use the reusable `web-ci.yml` workflow
with separate application jobs and production gates (`Knowledge CI Required` and
`About CI Required`). Their checks are excluded from the shared package jobs.
Each production gate depends only on owner approval, change detection, and its own
application workflow; a failed, cancelled or unexpectedly skipped application cannot pass it.
Saika Docs keeps its dedicated quality workflow. Changes to the npm v3 lockfile
select consumers of the changed installed dependency entries, following both the
previous and current dependency
graphs, including nested versions and workspace links. Root dependencies, shared
configuration, CI scripts, and lock files that cannot be resolved confidently
select all workspaces. Repository documentation, text and release-check tooling,
dependency update policy, and infrastructure lint tooling skip package jobs.
Unknown shared scripts still select all workspaces.

Changes to `knip.config.ts` run the repository-wide unused-code check without
selecting application builds or tests. When combined with application changes,
only the affected applications and their dependents run their normal checks.

Repository formatting, CSS, document links, spelling, boundaries, contract
checks and tooling tests run on every CI invocation. The tooling tests check
the release manifest against the application sources, including shared window
guards and MQTT credential checks. Pull requests also validate every commit in the PR
range. Direct PRs use change detection. A PR from `integration/**/*` to `1.x`
checks every workspace, platform and applicable test suite, including infrastructure,
label preview and Knowledge links. For a separate full diagnostic run, use
`gh workflow run ci.yml --ref 1.x` and approve `ci-approval` in Actions.
Infrastructure checks run when workflows, Actions,
shell scripts, Dockerfiles, their lint configuration, or the infrastructure lint
tool change. Security checks remain enabled. `CI Required` rejects failed
detection, failed applicable checks, and unexpected skips. For pull requests to
`1.x`, it also requires `Analyze (javascript-typescript)`, `gitleaks`,
`dependency-review`, and `validate` to succeed.

After publishing a batch, start **Actions → Mainline services → Run workflow**
on `1.x` or run `gh workflow run mainline.yml --ref 1.x`. Approve `ci-approval`
for that revision. Pushes never start this workflow. Each manual run checks
both production sites, runs CodeQL, Gitleaks and OSV, syncs labels, routes
dependency updates and retires obsolete waiting PR checks. Vercel deployments
that require site checks wait for those results on the published commit.
The published site gates reuse a successful full integration run only when
the merged PR, exact Git tree, source workflow and required jobs match. This
includes every browser shard. Unavailable or incomplete evidence falls back to
normal site checks. The shared build, unit, desktop E2E and Docs jobs are not
repeated. Release, version and deployment workflows retain their own approvals.
Title validation reads the base branch policy and the current title from the API
on PR open, reopen, and push; editing the title or body does not rerun CI.
After fixing the title, rerun the failed `validate` job or push a new commit.
The Changes job summary lists the selected packages, runners, E2E shards, and reasons for a
shared or conservative selection.

Shared unit tests start after change detection and run against source. Shared
build jobs run alongside them and pass their platform's outputs to desktop E2E
jobs. Knowledge and About each build once. About runs four browser shards
and Knowledge runs two. The shards, quality checks and Knowledge Lighthouse
consume the same build artifact in parallel.
Browser and Lighthouse jobs install the dependencies of the site under test.
The archives preserve permissions and generated
files while excluding Next.js caches and standalone copies because browser checks
use `next start`. Coverage and core mutation checks run on Linux; other platforms
run normal unit tests. PR CI checks changed-code coverage when it runs.
`CI Required` validates the shared shard matrix and requires both application
gates to succeed. This job determines the CI result. Merging into `1.x` does
not depend on it. Vercel production checks use each site's own gate.

Bundle size checks reuse the build job outputs. Test reports process existing
CI artifacts in the final CI job, even after test failures, while keeping separate
platform and E2E suite reports. Cancelled runs and fork pull requests skip reports.
Label updates are previewed on applicable PRs and applied during manual
Mainline runs. Fork PRs skip the Labeler job.
Docs runs a local production-server k6 smoke test in its dedicated workflow.

### Dependency batches

All five Dependabot entries check for version updates on the first day of
each month at 02:00 in Asia/Tokyo. They send their PRs to
`integration/deps/queue`. The shared npm lockfile has one update policy.
Review and squash individual updates there. Keep major upgrades separate when
they require migration. GitHub initially targets `1.x` for security fixes.
Each approved Mainline run moves eligible open Dependabot PRs into the batch.
After routing, the same approved maintenance step requests recreation of
conflicting Dependabot PRs only when their sole signed commit is from
Dependabot and the batch is not being promoted. It skips active rebases,
repeated requests on the same commit and any changes to the proposed head.
It does not start CI. If a group no longer exists, close its obsolete PR
and let the next monthly check use the current groups.
A maintainer can change the base earlier for an urgent fix. Check the diff and
lockfile again after changing the base. No dependency PR is automatically merged.

To refresh conflicts without starting Mainline, the owner can run
`node scripts/maintain-integration.mjs refresh` from a trusted checkout
of the latest `1.x` with GitHub CLI signed in. This requests
`@dependabot recreate` on eligible conflicts in the existing batch.
It leaves branch creation, PR routing, testing and merging to separate steps.
If the default branch advances during review, fetch the new tip and retry.

Check the Vitest group separately. In each workspace, the UI and coverage
providers must match their test runner's peer requirements. Upgrade the
Docs Docker image to a new Node major together with the root Node engine
and build tools. Monthly updates still cover Node patches and minor versions.

Before promotion, check that there are no outstanding task PRs against the
batch. Freeze the batch and open one PR to `1.x` for rebase. Full CI is optional.
Approved Mainline maintenance recreates a missing dependency branch from
the latest `1.x`. It never resets an existing branch or moves updates into
a batch with an open promotion. If the batch falls behind, follow the fresh
batch procedure below. To restore a missing branch manually, run
`node scripts/start-integration.mjs deps/queue` with the GitHub CLI.

After routing, a separate job cancels obsolete waiting PR checks only after
confirming that the PR closed, changed its base or received a newer revision.
It preserves ambiguous runs, active work, deployments and releases.

OSV scans use directory-specific exceptions for the PDF image (Pillow)
and isolated npm runtime only. The 30 advisory IDs from
[the December scan](https://github.com/sasakiuri/oss/actions/runs/51938571521)
expire at `2027-01-09T13:27:46Z`. Upgrade the affected artifacts and remove
the matching entries as fixes become available. The application lockfile
has no exceptions. Run `osv-scanner --recursive ./` without a global config
to use the same filters as CI.

The root `braces` override pins a reviewed MIT-licensed depth-guard derivative
for the [braces recursion advisory](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm).
It preserves ordinary glob expansion and rejects nesting beyond 100 levels.
CI tests the installed transitive dependency's compatibility and depth guards.
GitHub currently reports this npm alias under the original package identity.
The dependency-review job corrects only the two known findings after matching
every alias to the reviewed name, version, archive URL, and integrity hash.
It also audits the installed package identities and runs the guard tests.
Replace this temporary override when an upstream fix passes the same tests;
keep dependency auditing enabled.

### Changing Application Code

Read the relevant section of the [architecture guide](ARCHITECTURE.md) for component
responsibilities, data flow and compatibility requirements. Test the affected
behavior, including failures and recovery. For asynchronous changes, cover delayed
responses and changes of connection or selection. For persistence changes, cover
upgrades with existing records, rollback and reopening.

Common additions touch a fixed set of places:

- **MQTT topics and commands** belong in `saika-protocol`. Add a fixed suffix and
  its kind to the appropriate scope table in `topics.ts`. For a command, add a row
  to `MQTT_COMMAND_ACTIONS` and a schema to `createCommandSchemas()`. Add the entry to the
  golden tests (`tests/topics.test.ts`, `tests/commands.test.ts`). On Lane, add the
  action's policy to the handler table for its topic scope.
- **Director MQTT command**: after the protocol row, add a method to the workflow
  class in `mqtt/application/` that takes one input object and builds the payload
  with `DirectorCommandPort.command(action, fields)`. The port validates the payload
  and sends it as built, so list the fields in schema order with texts already
  trimmed. Declare
  it in `DirectorMqttService` with the queue it runs in, give it an IPC procedure
  whose input picks the command's fields from the protocol schema, and delegate to
  it in a `create*ControlHandlers` factory, whose `controlled` block applies the
  control lock. Definition checks go in `CompetitionDefinitionPreconditions`. A
  command that carries out a recorded procedure decision has no IPC procedure of
  its own: the procedure module declares a command token, its application service
  checks the ledger, sends the token and records the Lane outcome, and mqtt serves
  the token in `registerMqttTransportCommands` with `registerControl`. The mqtt
  workflow takes the token's input type from the procedure module, and Lane
  answers use `LaneCommandOutcome` from `src/shared/laneCommandOutcome.ts`. Add its
  payload to `mqttCommandPayloads.test.ts` and review `mqtt-command-payloads.txt`.
  In transport tests, use `waitForPublication` with the exact topic and expected
  count before acknowledging a command. The default polling interval can exhaust
  the command's acknowledgement timeout. For commands queued on one competition,
  advance a fake clock to just before `COMMAND_TIMEOUT_MS` in `directorMqttFixtures.ts`,
  check that the second command is still waiting and then advance to the deadline.
- **Director procedure case**: an entry lifecycle that only moves a status is a
  table in `src/shared/*Lifecycle.ts`, read through `procedureLifecycle`: main
  folds and guards by it and the renderer offers its entry types. Rules that also
  read other state (a target examination's evidence hold, a range interruption's
  grant and recovery runs, a Final run's step) are functions in the same kind of
  shared module (`src/shared/*Lifecycle.ts`, `finalOperationRules.ts`) that return
  main's refusal or a code, so both sides keep one rule. For Start Lists,
  `startListRefusal` checks approvals and distribution rules. The service checks
  the source snapshot and authority, and the panel controls when to show the actions. A ledger entity extends
  `frozenRecord` with one fields type and is built by name. For a Qualification
  malfunction, keep entry requirements and scoring roles in
  `src/shared/qualificationMalfunctionEntries.ts`. Link the case
  to its competition or event with `CaseScopeLink`; a case that holds competition
  data adds a `CaseHoldCompetitionDataGuard` to the composite guard in
  `createCompetitionServices`. Lane commands follow the Director MQTT command item.
- **Director IPC contract**: export the contract from `src/shared/ipc/contracts`,
  building its schemas from the shared ones there (`primitives.schema.ts`,
  `wire.schema.ts` for v3 records, `caseEntry.schema.ts`, `caseScope.schema.ts`
  and the value lists the domain also uses); add it to `directorBridgeContracts`,
  and give its namespace an access rule in `DirectorOperatorAccess.ts`: the
  permission, and by procedure name any operation with another permission, a
  read that needs sign-in or a command open while signed out. Review the change in `operator-access-rules.txt` and
  refresh it by running `DirectorOperatorAccess.test.ts` with `vitest -u`.
  Register its handlers with `ipcRouter.register` in the owning module (the mqtt
  module also registers `operationalProfiles`, the receipt desk `ballotDesk`,
  `registerUpdater` the `updater` contract, and the EST backup verification
  module one contract for its capture, source and import services) and add
  its service to `src/renderer/services/index.ts`; `createContainer.test.ts` and
  `serviceCatalog.test.ts` fail when either is missing. The preload bridge and
  `ElectronAPI` follow. A Lane contract is added to `laneBridgeContracts` the
  same way, without an access rule; its renderer service is
  `createLaneService(namespace)`, which `services.test.ts` requires for every
  namespace. In Lane module tests, use `registeredHandlers(ipcRouter, contract)`
  from `tests/helpers/mockDependencies.ts` to check a single registration and
  infer the procedure signatures. Lane's `shotInjection.recordShot`, which the
  E2E specs use to record shots without a target, is registered whenever
  `app.isPackaged` is false. This includes manual unpackaged launches, development
  and E2E. Packaged releases omit the handler. Lane's contracts barrel lists only the names
  imported through it, and the renderer imports schema values from their contract
  file (`no-renderer-runtime-to-contract-barrel`).
- **Director case screen**: give the feature a `use…Cases` hook on
  `useCaseWorkspace` (its `load`, `casesOf` and default selection) whose commands
  take one input, run through `runMutation` and resolve `true` on success; forms
  clear their draft then. Render it with `CaseWorkspaceLayout` (or `CaseList`)
  and add the panel to its host. Other screens put their queries on
  `useScopedQuery`, keyed by their whole scope (its options cover polling, error
  clearing and failure texts, and reads that wait until a view opens), and their
  commands on `useAsyncAction`. Use `OperationalModeSelect` for a check's mode
  and pass the supported modes in the order the operator should see them.
  The renderer dependency rules apply by path: a
  component (`X.tsx`, also in feature subfolders and the window roots directly under
  `presentation/`) calls no service and reads no domain or system store, runs only
  its own `useX.ts` hook, and pure modules use no services, hooks or stores.
  `npm run depcruise` ignores only the violations listed in
  `.dependency-cruiser-known-violations.json`; refresh that list with
  `npx depcruise-baseline src --config .dependency-cruiser.cjs` only when it
  shrinks.
- **Director protest forms**. Keep the field order and each field's phase in
  `ProtestFormTransfer.ts`. Check the P and AP draft field IDs, including repeated
  signature fields, against the PDF layouts in `ProtestFormDraft.test.ts`.
- **Director built-in competition type**: every Rule Pack becomes a built-in type;
  add its id to `LANE_COMPETITION_TYPES` in the renderer's
  `features/shared/competition/supportedCompetitionTypes.ts` where Director should
  offer it. `supportedCompetitionTypes.test.ts` fails until every built-in type is
  listed.
- **Director scoring decision**. Add the decision and classify its effect and
  Range Incident Report requirement in `src/shared/scoringDecisionTargets.ts`.
  Check the input fields, projected score, revocation and whether the change
  requires a Final placement review.
- **Director MQTT results**. In the filing tests, use `relayQueries` in
  `tests/unit/main/modules/results/commands` to register typed firing-point assignments
  with the query bus.
- **Director result publication hold**: implement `IResultPublicationBlocker` in the
  owning module and add it to the `PublicationHolds` list in
  `createPublicationServices`. Boards, Results Books and the publication and
  declaration status read it through `ResultListStateReader`. A publication journal
  rule is a refusal function in `ResultPublication` that both the command and the
  replay call; a reader of a filed result takes its series from
  `qualificationSeriesLayout` or `finalSeriesLayout`. For unit holds, check the
  filed scores and evidence used by the ranking, verification and display.
  Cover unranked finalists in list verification. Result services take every
  collaborator from composition; unit tests pass the stand-ins in
  `tests/helpers/resultCollaborators.ts`.
- **Director migration**: add the next numbered file under
  `src/main/infrastructure/database/migrations/` and register it in `index.ts`. It
  may import only `./Migration`, Node.js built-ins by their `node:` specifier, `zod`,
  and `better-sqlite3`.
  Append its entry (version, name, file, SHA-256) to
  `tests/unit/main/infrastructure/database/published-migrations.json` and refresh
  `migrated-schema.txt` by running `PublishedMigrations.test.ts` with `vitest -u`.
  Never edit a published migration. A new table needs a section in the competition
  evidence catalog (`operational-archives/infra/evidenceSectionQueries.ts`) or an entry
  with its reason in `tablesOutsideEvidence`; `evidenceSectionQueries.test.ts` fails
  until it has one. For a table with both `event_id` and either `competition_id` or
  `source_competition_id`, also decide whether it selects related competition records.
  Add it to `competitionSources` or to the test's exclusions and check the selected
  records against the evidence format.
- **Lane migration**: add the next numbered file under
  `src/main/shared-infra/sqlite/migrations/` and register it in `index.ts`. It may
  import only `./Migration`, Node.js built-ins by their `node:` specifier, `zod` and
  `better-sqlite3`. Append its entry (version, name, file, SHA-256) to the `migrations`
  list in `tests/unit/shared-infra/sqlite/published-migrations.json` and refresh
  `migrated-schema.txt` by running `PublishedMigrations.test.ts` with `vitest -u`.
  Never edit a published migration or `SessionSchema.ts`.
- **Saika Node ledger migration**: add the next numbered file under
  `packages/saika-node/src/ledger/migrations/` and register it in
  `src/ledger/schema.mjs`. It may import only Node.js built-ins and
  `@sasakiuri/saika-protocol/v3-node/wire-digest`. Append its entry (version, name,
  file, SHA-256) to `tests/ledger-migrations.json` and refresh the schema snapshot by
  running `tests/ledger-schema.test.mjs` with `--test-update-snapshots`. Never edit a
  published migration. Use `createVersionOneLedger` from
  `tests/support/version-one-ledger.mjs` for upgrade tests from version 1. Compare
  the upgraded database with a separate ledger created by the current `NodeStore`.
- **Saika Node command or resource**: declare the operation in the protocol's
  `operation-registry.json` (or the kind in `resource-registry.json`), its wire
  schema and its OpenAPI path. In `packages/saika-node/src/app/roles.mjs`, add the
  command (its handler and, if needed, preparation, result access and the dependency of
  current result publications it can change, `reviewsPublications`) or the
  resource kind (list and get) to the permission that owns it. Add a route to
  `src/http/routes.mjs` only for a path other than `/commands` and
  `/resources/{kind}/{id}`. `tests/roles.test.mjs` and `tests/routes.test.mjs`
  check both tables against the protocol; refresh the capability snapshot for the
  intended change. Check `resultAccess` on both lookup and replay. A recorded
  rejection has a problem and a null result reference.
  A procedure-official command is an entry in
  `src/records/procedures/procedure-operations.mjs` instead; the roles registry lists
  those entries (see the Node README, "Procedure modules"). When adding a decision
  effect, check its owner binding and drafting rules, then describe its application
  in `decision-effects.mjs`. Reuse the checks in `procedure-case.mjs` for recording
  and confirmation. Compare validated UTC times with `utcInstantKey` to preserve
  fractional seconds beyond milliseconds. For a public procedure
  resource, declare the kind, revision support and any storage schema override in
  `publicProcedureKinds` in `src/records/cases/procedure-records.mjs`.
- **Saika Node archive check**: write the reader in
  `packages/saika-node/src/records/archive/` as a function `(db, identity, input)` of
  the verified snapshot, and add one `report` row to the `commands` table in
  `src/archive.mjs`: its usage, positional arguments, `input` (argument checks and local
  files), `read`, envelope and the states that need review (exit code 2). For an option
  specific to one or more commands, add the parser setting, owning commands and
  refusal message to `optionOwners` in validation order. Pin the command's
  output with a test that runs it through `runArchive`
  (`tests/support/archive-cli.mjs`).
- **Lane target device**: add the definition to `src/shared/target/targetDevices.ts`
  and to the lists in `tests/unit/shared/target/targetDevices.test.ts`. A device that
  offers a serial connection names its `protocol` (the session that opens the port and
  delimits whole records) and its `adapter` (which decodes one record into its impact
  point, device score and mode); a device with neither is a definition only. A new wire protocol is a `TargetProtocol`
  under `src/main/modules/connection/infra/usb/`, added to
  the table in `TargetProtocolRegistry.createDefault`. Match order follows the table,
  with the direct serial fallback last. A new record format is an `ITargetAdapter` in
  `src/main/modules/target/adapters/`, added to the adapter table in `target.module.ts`.
  Its id joins the `TargetProtocolId` or `TargetAdapterId` union. The device tables in
  `TargetDeviceConnection.test.ts`, `TargetProtocolRegistry.test.ts` and
  `target.module.test.ts` (under `tests/unit/modules/`) list every device id and alias
  with the profile acceptance, protocol and adapter it gets. Existing device identifiers
  and aliases are saved in settings and never change. The Connection tab offers the
  manufacturers of devices with an adapter (`CONNECTABLE_MANUFACTURERS`) under their
  `TARGET_MANUFACTURER_LABELS` name, and `isConnectableProfile` decides whether a
  saved profile can connect; a new manufacturer needs only its label.

Run `npx turbo depcruise` to check dependency direction. Update the relevant
manuals in `saika-docs` when behavior or screen labels change.

### Code Style

This project uses **ESLint 9** and **Prettier 3** with shared configurations. Run the following to lint and auto-fix:

```bash
npm run lint          # Check repository formatting, CSS, documents, text, and workspace code
npm run format:write  # Apply repository-wide Prettier formatting
npm run fix:styles    # Apply safe Stylelint fixes
npm run fix           # Auto-fix workspace lint + formatting
```

Japanese prose uses a half-width space between Japanese characters and English
words: `Director で競技を開始します` and `MQTT 接続を確認します`.
The root textlint configuration checks Markdown and plain-text documents across
the repository, including headings, table cells, and styled text. Numbers and
punctuation do not require spaces. Code, link destinations, generated changelogs,
and third-party notices are excluded. Run `npm run lint:text` to check spacing or
`npm run fix:text` to insert missing spaces. The rule also runs before commits
and in CI, independently of the Saika Docs legacy textlint baseline.

### Building

```bash
npx turbo build
```

## Commit Convention

Use the **Conventional Commits** format:

```
type(scope): message
```

**Examples:**

- `feat(saika-lane): add a session export option`
- `fix(eslint-config): correct TypeScript override`

**Types:**

| Type       | Description                                       |
| ---------- | ------------------------------------------------- |
| `feat`     | New feature                                       |
| `fix`      | Bug fix                                           |
| `refactor` | Code restructuring (no behavior change)           |
| `docs`     | Documentation only                                |
| `test`     | Adding or updating tests                          |
| `chore`    | Maintenance (dependency updates, config, etc.)    |
| `style`    | Code style changes (formatting, semicolons, etc.) |
| `perf`     | Performance improvements                          |
| `ci`       | CI/CD changes                                     |
| `revert`   | Reverting a previous commit                       |

## Branch Strategy

Use `1.x` as the stable branch. Only the owner (`@sasakiuri`) and authorized
agents using the owner's identity can push directly. Other contributors need
a PR with resolved review threads. Hosted CI is optional for every merge
into `1.x`. Force pushes and deletion are blocked for everyone.

### Owner workflow

1. Give each agent a task branch and worktree based on the latest `1.x`.
   Reserve files or directories with `npm run work:claim -- packages/nilay-news`
   before editing. Use `npm run work:claim -- --list` to inspect assignments.
   The command rejects overlapping paths across worktrees of one clone.
   Repeat with the full new list to change scope. Release it with
   `npm run work:claim -- --release` when finished. Claims are local,
   advisory and discarded for removed worktrees. Across separate clones,
   list each agent's allowed paths in the task. Assign the lockfile, shared
   contracts and workflow edits to a single integrator.
   Check each agent's work before combining it with other changes using
   `npm run work:claim -- --check`. The check compares committed work with
   the merge base of `origin/1.x` and reports staged, unstaged and untracked
   files outside the reservation. Pass a different base after `--check`
   for a task based on an integration branch. The check never edits files
   or changes the reservation.
2. One integrator fetches `origin/1.x`, combines the reviewed commits locally
   and runs `npm run test:changed` on the combined tree. Use
   `npm run test:changed -- --dry-run` to inspect the selection or add
   `--base <ref>` to compare with a different branch. This includes local
   edits, untracked files and dependent workspaces. Shared inputs can select
   every workspace. Run relevant browser tests separately. Push once with
   `git push origin HEAD:1.x`. If the branch advanced, rebase onto the new
   tip, resolve conflicts and rerun the affected checks before retrying.
3. Run Mainline services manually when the batch is ready for production
   checks. For the full test suite, use the separate manual `ci.yml` workflow.

### Pull request workflow

Other contributors use PRs. The owner can also choose this path for hosted
verification. Reserve integration branches for large, coupled changes and dependency batches.

| PR target                    | Source                                   | Merge method | GitHub Actions CI                    |
| ---------------------------- | ---------------------------------------- | ------------ | ------------------------------------ |
| `integration/<area>/<batch>` | One task branch                          | Squash       | None. Record local checks in the PR. |
| `1.x`                        | Integration branch                       | Rebase       | Optional full suite                  |
| `1.x`                        | Independent change, hotfix or version PR | Rebase       | Optional affected workspace checks   |

Vercel Git deployments are limited to `1.x`, `canary`, `staging` and, for
About and Knowledge, `integration/**`. Push task changes to a separate branch.
Review the combined site on the integration preview after the squash.

### Working in parallel with an integration branch

1. One integrator runs **Actions → Start integration** on `1.x` with a new
   name such as `saika/next`. Approve the request to create
   `integration/saika/next` from the latest `1.x`. Agents with authenticated
   GitHub CLI access can run `node scripts/start-integration.mjs saika/next`
   locally. Both paths refuse to overwrite an existing branch.
   Agree on the issues, package owners and dependency order.
   Assign a single writer for each shared contract, migration sequence, root
   lockfile and workflow. Land prerequisite changes first.
2. Each author or agent starts from that integration branch in a separate worktree.
   Use one branch per task, for example `feature/saika-director/import`. Keep
   test databases and server ports separate. Follow the local checks below and
   include the commands and results in the PR. Review the diff before squashing.
3. Use a Conventional Commit as the squash title. Check the final header
   including the PR number against the 100-character limit. Delete merged task
   branches and start follow-up work from the updated integration branch.
4. Keep batches reviewable. Stop adding tasks before the GitHub limit of
   100 commits per rebase. Freeze the batch, inspect the combined diff and run
   `git rev-list --count origin/1.x..HEAD`. Open one PR into `1.x` with a list
   of the task PRs. For optional full checks, approve the latest **CI** run
   through `ci-approval`.
5. If CI fails, fix the issue through another task PR and review the new run.
   If `1.x` advances, create a fresh batch from the new tip and replay the
   individual changes through task PRs. Never force push a shared branch.
   Allow only one batch at a time to enter final verification.
6. Check that no task PRs still target the batch. Resolve review threads,
   then rebase and merge the candidate. GitHub automatically deletes merged
   branches. Closing a batch without merging preserves the branch for review.
   Start the next batch from `1.x`. To undo a change, revert the
   corresponding rebased commit on a new branch and open a PR into `1.x`.

The repository enables squash and rebase. The `1.x-history` ruleset protects
the branch for everyone. The separate `1.x` ruleset limits its exception to
the owner. Keep branch policy in `scripts/setup-branch-protection.sh` to avoid
conflicting classic protection in `.github/settings.yml`. Inspect the rules with
`scripts/setup-branch-protection.sh --dry-run` before applying changes.

## Changesets (Version Management)

This project uses [changesets](https://github.com/changesets/changesets) to manage versioning and changelogs. When you make changes that affect a package's public API or behavior, add a changeset:

```bash
npx changeset
```

You will be prompted to:

1. Select the affected package(s).
2. Choose the semver bump type (`patch`, `minor`, or `major`).
3. Write a short summary of the change.

Commit the generated file in `.changeset/` with your change. Once the batch
lands on `1.x`, run `gh workflow run version.yml --ref 1.x` and approve
`ci-approval` to create or update the version PR. After merging that PR,
run `gh workflow run ci.yml --ref 1.x` and approve the full suite once on
the final commit. After it succeeds, run and approve Version again to tag
the release if no changesets remain. Version and Release require the latest
manual full CI run on the exact commit to have passed. If `1.x` advances,
verify the new commit first. If no Release run starts for the tag, dispatch
`gh workflow run release.yml --ref v<version>` on the existing tag.

Lane, Director, Vista, and Docs form a Changesets fixed group. A change to any suite
package advances all four to the same version. The shared `v<version>` release contains
the three desktop applications and documentation. Shared configuration packages are
versioned separately. The npm publish workflow selects public workspaces from their
package manifests. Turbo builds their prerequisites before Changesets publishes.

Keep the applications in `scripts/saika-suite.json` aligned with the fixed group.
`scripts/saika-suite.test.mjs` checks membership. Both the local pre-release check
and CI use `scripts/saika-suite-version.mjs` to compare versions. The release and
canary workflows use `scripts/saika-artifacts.mjs` to derive installer, update
and checksum paths from the same manifest. They build the Electron workspaces
in manifest order, then check their packaged notices in that order. The Linux
release job uses the same products and directories to check AppImage startup.

## Pull Request Process

1. **Create a branch** from the intended PR target described above.
2. **Make your changes** -- keep commits atomic and focused.
3. **Add a changeset** -- run `npx changeset` if your changes affect package consumers.
4. **Run checks** -- ensure the following all pass:
   ```bash
   npm run check
   npm run test:tooling
   (
     set -e
     trap 'npm run postinstall' EXIT
     npm rebuild better-sqlite3
     npm test
   )
   ```
5. **Submit a PR** to that target with a clear description and local test results.
6. **Address review feedback** promptly.

## Reporting Issues

Use [GitHub Issues](https://github.com/sasakiuri/oss/issues) to report bugs or suggest features. Please include:

- Steps to reproduce (for bugs)
- Expected vs. actual behavior
- Environment details (OS, Node.js version)

## License

Contributions are licensed under the terms of the package or file you change.
Saika packages use [Apache License, Version 2.0](packages/saika-docs/LICENSE).
The repository default is [MIT](LICENSE). Keep existing license exceptions,
third-party notices and copyright statements intact.

See [the Next.js reference guide](docs/reference-nextjs.md) for document APIs, telemetry, local development, PDF output, and the textlint baseline policy.
