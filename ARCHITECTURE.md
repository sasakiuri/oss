# Architecture

Saika includes three Electron applications, a headless records service, a documentation
site, and shared packages. Lane connects to targets and records shots. Director manages competitions
and coordinates Lane instances. Vista displays their data on audience monitors.

## Repository Structure

| Package          | Contents                                                      |
| ---------------- | ------------------------------------------------------------- |
| `saika-lane`     | Target connections, sessions, scoring, printing               |
| `saika-director` | Events, athletes, Lane control, adjudication, results         |
| `saika-vista`    | Audience windows and display PC management                    |
| `saika-node`     | Private case records, hearings, evidence storage and recovery |
| `saika-docs`     | Japanese manuals and the Next.js documentation site           |
| `saika-protocol` | Shared message schemas, MQTT topics, and Vista transport      |
| `saika-ipc`      | IPC contract definitions shared by Lane, Director and Vista   |
| `saika-platform` | Main-process parts shared by Lane, Director and Vista         |
| `saika-rules`    | Versioned competition definitions and validation              |
| `saika-updater`  | Update downloads, installation, and restart coordination      |
| `repo-tooling`   | Repository formatting, styles, document links and boundaries  |
| `*-config`       | Shared lint, formatting, TypeScript, and Lighthouse settings  |

npm workspaces links packages locally. Turborepo runs builds and checks according
to `turbo.json`. Changesets keeps Lane, Director, Vista, and Docs at the same
version; shared configuration packages have independent versions.

## Competition records service

Director's receipt desk uses the operator's enrollment to reach one Saika Node over
mutually authenticated HTTPS. The Electron main process holds the credentials. The Node
runs independently of Director and stores the immutable filing, subsequent submissions,
command outcome and private evidence in its own SQLite database. It checks the current
grant on each request. Officials use verified appointments and the event’s adopted procedure to close a ballot and record a referral decision. A configured venue exchange replicates receipt metadata over authenticated MQTT. Recovery opens an archived copy read-only. The Node's capabilities
endpoint identifies the workspace, meet, principal and available operations. Director's
desk schemas for v3 records are linked to the types `saika-protocol` generates from the
wire schema (`wire.schema.ts`), so a wire change that a desk schema no longer matches
fails Director's typecheck. Director's desk and the Node's office client read the enrollment's credentials and
build their TLS and authentication options with protocol `v3-node/node-credentials`;
Director's `DeskConnection` builds every request path and checks each command acknowledgement.
Both desks fetch up to eight resource references at a time. Each collection checks the
kind, schema and path of every reference before fetching details. The receipt desk
keeps the server cursor even if no entry on the page belongs in the case history.

Inside the Node, `app/roles.mjs` describes the grant terms, commands and readable
resources for each permission. `http/routes.mjs` lists the HTTP API in matching
order, and `app/composition.mjs` builds the stores on the ledger. In
`records/procedures/`, `procedure-operations.mjs` lists the commands of a
procedure official. `decision-application.mjs` uses `decision-effects.mjs` to
select the handler for recording or confirming an application. The handlers
share the decision and receipt checks in `procedure-case.mjs`. The papers
for a manual outcome are defined in `paper-extensions.mjs`. Notice dispatch,
receipt, copy correction and manual reconciliation use `utcInstantKey` to
compare UTC times with their full fractional precision.
`records/cases/procedure-records.mjs` owns the procedure tables, readable
procedure resources and case closure checks.

The personal service in `app/solo.mjs` uses `records/personal/` for simulator
registration and original records. The offline `score-replay-desk.mjs` binds
the readiness token to the selected step and revision. It sends `ResumeStep`
for a paused review and `AuthorizeStep` for a new one after confirmation.

`ledger/schema.mjs` declares the numbered migrations applied when a writer
opens the ledger. The writer and `office-checkpoint.mjs` share a 64-bit filing
count and monotonic timestamp. The worker waits at least two seconds after
the last busy period before a periodic WAL checkpoint.

Dependency-cruiser checks import direction between `http/`, `app/`, `records/`
and `ledger/`. The venue exchange belongs to the records layer. The HTTPS
office client in `client/` depends only on its own modules and common wire
and validation helpers within the Node. Library modules cannot import command-line
entry points. These retain their paths in `src/`, including `venue-sync/status.mjs`.
See the [Node operator guide](packages/saika-node/README.md).

## Application Composition

Lane and Director construct services under `src/main/composition/`. Electron
entry points handle application and window events. Feature modules are declared
with `defineModule`, which derives the services `register` receives from the
`deps` list, and listed in a static catalog; `ModuleLoader` checks the whole catalog
before registering any module and passes each module only the services it declared.
The registry must satisfy the `ServiceRegistry` type in `composition/ServiceRegistry.ts`.
Feature code is separated into layers:

- `domain/` defines competition objects, rules, and service interfaces.
- `application/` coordinates operations through those interfaces.
- `infra/` implements storage, device, and network access.

Lane's `createLaneServices` builds the registry from `createCoreServices` and
`createProcedureServices`. `createLaneApp` loads the module catalog and restores
state. Each module's `register` returns its renderer event rules and an optional
`dispose` callback. When the main window closes, Lane calls those callbacks in
reverse registration order, releases the subscriptions from `bindCompetitionEvents`
and stops event forwarding, timed-target control and the competition timer.
A print window can still be open.
Lane closes SQLite on the application's `will-quit` event. `bindMainWindow`
registers window controls. A Lane feature
reaches another feature through its public interfaces or a service built in
`composition/`, never through the other feature's `infra/`, and it reads or writes
another feature's tables only through that feature's port. The session module owns
the `shots` table and its row format (`SqliteShotTable`). `Shot` validates both new and
restored shots, retaining the original ID on restore. Qualification recovery stores
credited shots and realigns preserved originals through `ISessionShotStore`, and the
session leaves out annulled originals by asking `IAnnulledShotReader`, which the
recovery adjudications implement. The module that owns a stored form also maps it:
`SessionFactory.toStorageData`/`fromStorageData` for a session, `ShotSnapshot` for
adjudication evidence and `CompetitionRecord` for a competition, which the reserve
transfer bundle reuses. Director-assigned Lane state, the athlete assignment and the
Director membership, belongs to the `lane-assignment` module; the MQTT module only
publishes it. A module defines the
command and query tokens of the handlers it registers, with their input and output
types, in `application/tokens.ts` and exports them from its `index.ts`; other modules,
composition and startup import them from there. Module `index.ts` files export no
`infra/` classes; composition imports them by path. Lane maps each event name to
its payload in `EventMap`. The same names constrain both publishers and listeners.
`LaneInterruptionRecord` carries the clock evidence through resume transitions.
The service coordinates persistence, mode changes and notifications.

In Director, command and query tokens carry their bus kind at compile time.
Both buses dispatch by name through `DispatchBus`. Each has its own registry
and middleware chain.

Director's `createApp` in `createContainer.ts` combines service factories. Each
factory builds its services once; `createApp` passes the factory results to later
factories and spreads them into the registry. Repositories and services used by
more than one module are built in composition and passed through `ServiceRegistry`;
a module does not construct another module's `infra/` or query its tables: it reads them
through the owner's reader or service, such as `IChampionshipRecordReader` for
championship, event and participant rows. Module `index.ts` files export no `infra/`
classes; composition imports them by path, and dependency-cruiser rejects a
module's import of another module's `infra/`. Composition also reads the environment
variables and command-line flags once into the `runtimeOptions` entry; modules do not
read `process.env` or `process.argv`. ESLint keeps `better-sqlite3` and `fs` out of
feature `application/` and `domain/` code. `createAppRuntime` starts and stops modules and event
forwarding. Modules stop before infrastructure; pending Lane repository writes
finish before SQLite closes. Module registration is not transactional, so a
registration failure can leave partial side effects.

Dependency-cruiser checks import direction, including type-only imports, in
Lane, Director, Vista and the shared packages. Feature
code uses service interfaces without importing application startup or concrete
network adapters. Run `npx turbo depcruise` to check these dependencies.

Each application holds a single-instance lock. A second launch focuses the running
window in Lane and Director and reopens the operator window in Vista.

## Shared Competition Rules

`saika-rules` stores rule authority, edition, effective dates, references, and
capabilities for scoring, course of fire, ranking, commands, and adjudication.
It has no application, UI, transport, or persistence dependencies. Lane and
Director share common fields through `projectRulePackMetadata`, `ruleStageOverrides`
and `ruleSeriesMetadata`. Their adapters own the distinct timing and scoring models.
Local definitions can supply fallback policies. The ISSF and JRSF 10m finals
build their match commands from the stages, series and timers in the course of
fire. The ISSF 25m Rapid Fire and Standard Pistol qualification packs use their
match stages to define malfunction, missing-shot and interruption procedures.

The target faces and scoring gauges a Rule Pack names by ID are also defined
there (`TargetScoringProfile.ts`, `ScoringGaugeProfile.ts`): ring lines, the
ring the aiming black starts at, inner ten and gauge diameters. Lane scores and
draws with them, and both Vista sources take a definition's target from
`targetFaceGeometry`, so a face is written once.

`defineRulePack` validates references between capabilities before freezing a
definition. Rejected inputs remain unchanged. Stored and exchanged fingerprints
identify rule content and must remain stable across refactoring.

## IPC and Renderer State

Lane and Director define process messages with Zod contracts under `shared/ipc/`,
using `defineContract` from `saika-ipc`. Contracts supply channel names,
input/output schemas, and TypeScript types:

1. Each application's `IpcRouter` uses the shared `IpcProcedureRegistry` to install all handlers
   for a contract together. The router validates requests and responses. `InferHandlers` types each handler's result by the
   procedure's output schema. Director returns the parsed response. Lane returns the
   original response, so its handlers must satisfy both the input and output types of the schema.
   A response outside its contract is logged and
   replaced by an invalid-response error.
2. Preload scripts build invoke namespaces with `createProcedureBridges` and subscriptions
   with `createEventBridge`. The bridge logs and drops invalid events. Lane forwards the
   original object after validation. Director forwards the parsed value.
3. Renderer services call the bridge; `unwrap` returns the data of a successful
   response and throws `ServiceError` for a failed one.

`saika-ipc` holds only what behaves the same in every application. Routers, event
forwarding, command and query buses, and error codes stay in each application.

Lane and Director list their procedure contracts in `laneBridgeContracts` and
`directorBridgeContracts`, keyed by `window.electronAPI` namespace. The preload
bridge and the `ElectronAPI` type are derived from that map. Lane's
`shotInjectionContract`, which records a shot without a target for E2E tests,
is outside the map. Main registers `shotInjection.recordShot` whenever
`!app.isPackaged`, including manual unpackaged launches, development and E2E.
The window argument tells preload to expose the bridge. Packaged builds omit
the handler. Director's operator
access table holds the access rule of every procedure: one entry per contract
namespace with its permission, and by procedure name the operations that need
another permission, the reads that need sign-in and the commands open while
signed out. A contract without an entry, or a misspelled procedure name, fails
type checking. The operator access middleware applies the rule before the
handler runs; queries are open by default so displays keep reading while signed
out. All three applications build their update procedures
with `createUpdaterContract` from `saika-updater/ipc`. Vista supplies its
existing channel names and Lane and Director use the namespace defaults. Their update
panels follow the update state with `useAppUpdate` from `saika-updater/renderer`.
It subscribes before reading and gives a pushed state precedence over an older
read or check result. Switching sources clears the busy flag and error, and
pending actions from the previous subscription can no longer change them.
All three applications install a downloaded update only on explicit restart.

Vista defines its operator and audience procedures in `shared/ipc.ts` with
`defineContract` and installs them with `IpcProcedureRegistry`. Their channels
carry the value itself, with no response envelope, and a failure rejects the
request. TypeScript checks handler results against the output schemas, and the
preload validates each response at runtime. Its update procedures answer with the envelope of `createUpdaterContract`,
which the preload turns into a value or a rejection.

Lane uses `ContractEventForwarder` and Director uses `DomainEventForwarder` to
convert domain events to IPC payloads; modules return their forwarding rules at
registration. A rule names the renderer event by its `eventsContract` key, which
fixes the channel and types the payload by the event's schema. A Lane event is
forwarded by the module that maps it or serves the matching IPC read; the mqtt
module forwards the safety state and Director membership changes it serves.
Director's events sent outside a module use the same typed sender. Renderer hooks subscribe and update Zustand stores.
Subscriptions are removed when their owner stops or unmounts.

Contracts can be imported by all three processes without loading Electron services
or main-process code. The main process checks authorization separately from schema
validation.

In the Lane renderer, `useFocusTrap` includes the first `summary` of each
`details` element in the tab order and skips controls hidden in closed sections.

In the Director renderer, hooks own IPC and components render what hooks return.
`useScopedQuery` holds one scope's data for one visit of that scope and drops
responses of an earlier visit, of an unmounted owner or of a replaced request,
so its correctness does not depend on a host remounting the panel with `key`.
Screen queries use it with a key that names their whole scope; its options cover
what differs between screens: when a read clears the shown error and how a failure
reads, polls that pause while a command runs, reads that wait until their view is
open, background refreshes, and command answers stored as the newest response.
A command can replace a single case with a functional update through `setNewest`
and invalidate reads started before the update. Equipment selections made during
the initial read also fetch a fresh list to include the other athletes. The
competition control screen reports errors only for current MQTT snapshot queries
and keeps the last known state on a failed refresh. The participant and assignment
editors share `useEditorSaveState`. They keep local edits across refreshes and
mark a draft as saved only if it still matches the submitted revision.
`useScoreCorrections` discards a pending preview when the draft changes or
the visit ends. Pausing a poll in `useScopedQuery` invalidates its pending read
and clears the loading flag. The Range Incident Report workspace keeps the
previous reports until the next ones arrive and ignores late replies from
earlier visits. The desk sessions and `useLiveSnapshot` keep their own lifecycles.
`useAsyncAction` stays busy until all its actions settle. Its `exclusive` option
ignores a second request while the first runs.
Championship screens share a store and request numbers.
`useChampionshipActions` checks that the caller is mounted, the request is current
and the selected event still matches. Its `loadEventRoster` reads participants
and assignments together. Each screen decides which failures to report.
Another panel asks for a reload through a `refreshSignal` value instead of a
remount, so forms keep their drafts with their case; dispatched commands continue
after leaving a screen. Reopening reads persisted state. Command results and
refresh errors are reported separately. Case panels share `useCaseWorkspace`,
built on `useScopedQuery`, which owns one scope's list, selection, one command at
a time and the reload after every command, also a failed one, because the command
may have been recorded although its response was lost. A feature hook exposes its
commands, and forms call those commands rather than renderer services.
`CaseWorkspaceLayout`, `CaseList` and `CaseWorkspaceHeader` are the shared case
views. The Node desks share their connection lifecycle, paging and command
identities in `features/shared/desk`.

In the Lane renderer, views in `components/` and `screens/` call no renderer
service: a view's IPC sits in a hook beside it (`useX.ts` next to `X.tsx`) or in
a shared hook or store, and `no-renderer-view-to-services` checks this by path.
A hook that loads a value when its view mounts uses `useLoadedValue`, which keeps
only the newest load's reply or failure and drops a reply that arrives after a
newer load or after unmount. State that main pushes follows `subscribeThenQuery`:
subscribe to the event, then query, and let an event win over an older reply.
Main announces the competition state the screen shows as one `competitionStateChanged`
carrying the `CompetitionStateDto` that `getCompetitionState` answers, read after each
change of it; the store applies it whole, startup restores the first one, and only the
clock (`timerTick`, `timerExpired`) travels as its own events.
Startup watches for changes until its joint competition and history read settles.
`useSessionEvents` owns subsequent history reads. On session start, the store
resets the previous session before setting the ID and discipline. This dismisses
pending confirmations even when the ID is reused. A partial reset clears the
same shooting data while keeping the ID, discipline and mode.
On `shotHistoryRevised` the hook
discards older replies and takes the affected shots from storage, keeping
unrelated live deliveries. `TargetControlRead` distinguishes an unavailable or
pending read from a loaded value, including a loaded `null` for a series without
athlete controls. The retry button and its command use the same eligibility check.
Event and startup changes go through named store actions. Saved user
preferences (lane number, volume, competition type) live in their own store, so
competition and session resets never touch them. A delayed startup read applies
only to fields that have not been saved since that read began.
The progress policy decides
the Preparation, Match and Next Stage buttons and what a click or Numpad 1, 2 or
3 does from one place (`localProgressButtons`, `localProgressCommand`).

Main sends a window `operatorSessionChanged` when its operator signs in or out,
the session expires or ends with an account change, or the sign-in requirement
changes. The renderer keeps the status in the operator session store, which
counts operator changes; screens with operator-scoped data, such as the desks
and the Results Book workspace, clear themselves on a change through
`useOperatorChange`.

### Local relay setup

The assignment editor uses `assignmentGrid` for entry-order placement and
`useFiringPointAssignmentEditor` for drafts, undo and saved-grid conflict detection.
`supportsLocalAssignment` scopes shortcuts to supported individual qualifications.
The normal computer draw stays independent of local placement.

In Control, `useChampionshipAssignment` reads the event and its roster.
Both workflows use `buildFiringPointAssignmentPlan` to match the saved grid
to the available Lanes. `reviewLocalRelay`
checks the whole plan and identifies pending membership and missing assignments.
`prepareLocalRelay` reads fresh event, roster, grid, results and MQTT data after
confirmation, after joining and before linking results. It only invokes existing
IPC operations. Each remains subject to main-process validation and authorization.

The persisted control store separates unfinished setup (competition, championship,
event and relay IDs) from the result destination. A retry recomputes the work from
current Lane reports. It never silently replaces a different athlete. A single
in-flight action guard survives navigation but resets on restart. Emergency STOP
runs independently. The sticky bar and monitor use live snapshots, and the
estimated countdown never dispatches commands.

## MQTT Control

`saika-protocol` supplies MQTT schemas, payload types, and command validation. It
also owns the topic grammar: `mqttTopics` builds every topic, `mqttTopicFilters`
the wildcard subscriptions, and `parseMqttTopic` reads a received topic back.
`MQTT_COMMAND_ACTIONS` maps each command action to its topic scope and schema;
command topic builders accept only the actions of their scope.
`laneRetainedCompetitionTopics` lists the retained topics a Lane publishes for a
competition; Lane clears them when it leaves, and Director again when the
competition finishes. Its portable modules
depend on Zod and local contracts. Competition policies remain in the
applications and `saika-rules`.

| Director component                   | Responsibility                                                            |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `mqtt.module.ts`                     | Adapter construction, IPC registration, lifecycle                         |
| `DirectorMqttService`                | Control operations and their queues, broker session wiring, snapshot      |
| `CompetitionStateRegistry`           | Retained competition state, active competition, command preconditions     |
| `Competition*Commands`               | Membership, sighting and MATCH timers, finish and cleanup                 |
| `*Commands` workflow classes         | Final, timed-target, recovery, interruption, transfer and safety commands |
| `DirectorMqttConnection`             | Transport listeners, subscriptions, reconnects                            |
| `DirectorLaneReadiness`              | Lane capabilities and expiring clock assessments                          |
| `LaneHardwareMonitor`                | Heartbeat expiry                                                          |
| `CompetitionExpiryScheduler`         | Timer deadlines and expiry retries                                        |
| `DirectorMqttReceiver`               | Payload validation and delivery routing by topic kind                     |
| `DirectorMqttState`                  | Lane state, shot history, final-snapshot waits                            |
| `MqttCommandDispatcher`              | Publishing, acknowledgements, deadlines                                   |
| `MqttObservationRecorder`            | Shot, evidence and firing-window journals; domain events                  |
| `BrokerRuntime`                      | Embedded broker; switching between embedded and external                  |
| `EmbeddedMqttAccessPolicy`           | Lets a Lane publish only the topic kinds it sends, under its own Lane ID  |
| `registerMqttTransportCommands`      | MQTT commands other modules send through the command bus                  |
| `create*ControlHandlers`             | IPC handlers: control lock, input mapping, safety audit journal           |
| `createFinalScriptStepPort`          | Runs a confirmed Final script step as a sequence of MQTT controls         |
| `CompetitionDefinitionPreconditions` | Definition checks shared by IPC, Final script and command bus             |
| `DirectorCommandPort`                | Command identity, validation by the action's schema, topic scope          |

Final control passes the Rule Pack's `RuleCommandScriptStep` to the MQTT executor.
The executor dispatches each effect or leaves a step without a transport command.
The renderer receives the presentation fields through the Final operations contract.

For `advance-series`, `getNextSeriesTimer` selects the destination series.
With `resumeOnly` the destination is the current series, including the last
one. Timed-target programs and stage-timed series need no new series timer.
After a successful broadcast without a new timer, `CompetitionTimerCommands`
keeps the active stage clock if it belongs to the command's stage.

`KeyedOperationQueue` orders operations that share a competition or membership.
`RuntimeOperationGate` excludes broker changes while controls are running. Every
MQTT command, from IPC or the command bus, is one control: handler factories apply
`controlled` and command-bus registrations `registerControl` where they register.
Code already running inside a control joins it instead of queueing again, and a
broker change cannot start inside a control.
Recovery and interruption workflows and the retained Final cue share the competition
queue. Safety STOP
and clearance use a separate safety queue, allowing STOP while a competition
command awaits acknowledgement. Queued operations read state when execution
begins, and batch commands retain individual Lane failures.

`DirectorMqttService` owns queue acquisition; workflows must not reacquire the same
queue. Broker changes wait for earlier controls and invalidate pending commands,
clock assessments and expiry callbacks. They cannot retract a network write that
has already started.

Procedure modules carry out their recorded decisions on Lane through command tokens
that mqtt serves as controls in `registerMqttTransportCommands`: range interruption
STOP and resume, Final and Mixed Team retirement, Final script steps, Qualification
recovery, Final recovery firing and reserve Lane transfers. The module's application
service checks its ledger, sends the command and records the Lane outcome. The
renderer calls one procedure of the module and never reports a Lane outcome itself.
`RangeInterruptionService` prepares a command from the same ledger state used
to validate it. A range retry addresses only the Lanes still awaiting confirmation.
Before recording the reply, the service reads the current state again.
`QualificationRecoveryExecutionService` records the first Lane observation by
run and publication time. Different states with that same key get a state
digest suffix so a replay still finds the original event. The recovery view
reports the latest command error or Lane refusal and clears it on success.
The reserve transfer workspace groups the histories of all requests in one query.
It returns the requests, operation names, prepared summaries and digests, and the first
recorded resume grant. Full snapshots stay in the journal until a transfer needs them.
Each command rechecks the journal before sending the next step.
In Final operations, the entry type determines which step and execution fields
are required. Only execution results refer to a confirmation. Individual and
Mixed Team retirement entries carry command outcomes, and a void carries none.

Lane's MQTT module builds the publishers and replay coordinator in
`createMqttPublishers`, the inbound handlers in `createMqttCommandHandlers`
and the operator controls in `createMqttIpcHandlers`.
Lane's handlers share one `LaneCommandProcessor`, which validates payloads and
issuer authorization, deduplicates commands, and sends acknowledgements. Tier1,
broadcast, and per-Lane handlers each declare a table of the actions in their
topic scope: the protocol schema and one `LaneCommandPolicy` per action, which says
whether the action requires Lane startup to be complete, what an active safety stop, interruption
or pending reserve transfer does to it, and after which error codes the same command
ID may run again. The processor checks targeting, startup readiness and duplicate
IDs before sending `executing`. It then checks the safety stop, interruption and
transfer policies. An action without a `case` in its handler fails type checking.
Commands that change a competition or session also go through the command bus, where
`ReserveTransferCommandGuard` holds a listed set of them while a transfer is pending.
The broadcast handler checks the subscription generation before executing a
command, including after sending `executing`. Leaving the competition cancels
pending waits for Director start times. The handler delegates to
`DirectorProgression` for stages, series, timers and finish, `DirectorShootOff` and
`DirectorTimedTarget` for shoot-off windows and timed-target sequences. These
services accept retried commands and check the safety stop again after each wait or
lookup. A match start also checks the safety stop between advancing to the
match stage and opening the first series. `timedTargetProgramTiming` provides
the same signal offsets for the Lane schedule and the shoot-off slots. Only
the shoot-off timer rounds up to seconds. Both an explicit finish and an
advance past the last stage close the session before the phase event.
`LaneTimerService.startAt` calculates the remaining time from the original
start and duration on each retry. After saving an expiry it checks that the
same timer is still current before notifying listeners. An interruption
resume fails if the authorized timer has already expired when Lane checks
the saved competition.

`MqttConnectionController` connects and disconnects the broker and publishes the
retained states on connect. `laneRetainedTopics` lists Lane's retained topics once, in
publication order, each with a scope: `lane` (published before startup is READY),
`ready`, `competition` or `assignment`. The connect sequence and `RetainPublisher`'s
republish both publish from that list, and leaving a competition clears its
competition and assignment topics, each through its owner's queue, after the state it
has already queued. A shot that the shoot-off or qualification recovery outbox
captured is published only on that workflow's topic, live and on the reconnect
replay. `CompetitionShotHistory` indexes one session snapshot by competition stage,
series and shot mode. Scoring, replay and EST complaints use the same ordering,
including shots excluded from replay when numbering the series.

The Lane-owned signals (Range Officer request,
qualification malfunction, EST complaint) share `LaneSignalService`, which allows
one active signal per kind, and `laneSignalIpcHandlers`, which serves each signal
over IPC and publishes every change retained. The qualification malfunction and EST
complaint capture, check and store their shared context with
`captureLaneSignalContext`, `copyLaneSignalContext` and the context column mappers of
the `lane-signal` module. A Lane answers a query on `laneQueryRequest` with the result
schema of its method from the protocol's `LaneQuery`, which keeps only the keys it
lists, in its order, so an IPC DTO change does not reach MQTT. Publishers and other
ordered work use `SerialQueue`, which runs operations one at a time in call order. Transport
listeners, timers, and pending work belong to the active connection or competition
lifetime.

Add message fields in the shared schema and test both endpoints. Each scope in
`topics.ts` maps fixed suffixes to kinds. These tables supply the builders in
`mqttTopics` and the kinds returned by `parseMqttTopic`. A new command needs a row
in `MQTT_COMMAND_ACTIONS` and a schema in `createCommandSchemas()`. Topic
strings and action names are a released contract pinned by golden tests, so each
addition also needs its golden entry. Incompatible messages need a protocol
version change. See the
[MQTT specification](packages/saika-docs/lane/MQTT_DESIGN.md) for topics, payloads,
issuer validation, timing, and reconnect behavior.

## Target Data and Serial Timing

Lane processes target data in this order:

```text
Serial port → protocol session → data pipeline → device adapter
            → shot ingestion → shot routing → session repository
            → events → UI / MQTT / logs
```

`USBDeviceDetector` enumerates ports; `USBConnectionLifecycle` opens, closes, and
reconnects them. `TargetProtocolRegistry` selects the session that the device's
definition names, and every session delivers whole records with their arrival time.
MT201 splits its text stream into lines; it drops a partial line after one second
without data and discards unread data beyond 1 MiB. BPT-216 keeps only shot records,
and RedDot also handles initialization, polling, and replies. RedDot timestamps
a complete frame when structural validation begins, before acknowledging it. A Kohto profile saved
without a device ID reads the MT201 line stream. `DataConversionService` passes each
record to the adapter the definition names, which decodes its impact point, device
score and mode (the session mode for devices that report none); the pipeline adds the
record's arrival time and bytes.
`ShotIngestionHandler` passes shots to `ShotRoutingService` in receipt order. The
service journals each shot, then records it in the session or finalizes it as
quarantined, rejected or nullified evidence; the decisions are pure functions in
`ShotRoutingPolicy`. Domain events then notify consumers. The timed-target service uses `evaluateTimedTargetShot` to decide whether to
accept the observation and whether to record a new shot. For each new shot, it records the observation before publishing the updated state. `AssignedMalfunctionFiringContextSource`
checks the current series, participant, Rule Pack and safety stop for both
Qualification and Final recovery before applying the plan for that round.
The immediate shot sound
uses a separate IPC notification.

`TargetModeSynchronizer` keeps the target's mode in step with the competition.
Device identifiers, serial settings, protocols, and adapters are defined in
`src/shared/target/targetDevices.ts`, which the main process and renderer share.
Saved settings and Director messages carry these identifiers, so they stay fixed.

`SerializedProtocolTimer` runs deadlines on the session's queue and checks
cancellation both when a timeout fires and when queued work starts. Clearing a
native timeout cannot cancel work already queued behind a serial write. Sessions
cancel their timers on shutdown or replacement; write callbacks also check the
connection generation.

Device formats and verification limits are documented under
[Lane specifications](packages/saika-docs/lane/SPEC.md#動作環境と対応機器).

## Storage

Lane stores data in Electron's `userData` directory:

| File              | Contents                                                               |
| ----------------- | ---------------------------------------------------------------------- |
| `saika-lane.db`   | SQLite sessions, shots, scores, and related records                    |
| `settings.json`   | Application, device, user, and MQTT settings                           |
| `saika-lane.json` | electron-store compatibility settings and connection/competition state |

`SqliteDb` opens the connection and passes a migration catalog to `MigrationRunner`.
Schema creation, pending migrations and `user_version` updates share one immediate
transaction. A failure rolls back the upgrade; newer unsupported versions are
rejected. The write lock lasts for the whole upgrade.

Migrations have consecutive versions and do not manage transactions themselves.
Published SQL stays unchanged and independent of current feature code; repairs
use a new migration. Director has its own `schema_meta` migration runner. In
Director and Lane, a manifest lists every published migration with its file hash
(Lane's also lists its unversioned base schema, `SessionSchema.ts`), and a snapshot
pins the schema that the full catalog creates; tests reject an edited migration, an
unlisted one, and imports of application or protocol code.

Lane keeps reviewed software inventory originals in `saika-lane.db` by their
SHA-256; electron-store, which rewrites its whole file on every change, holds only
each profile's latest digest. Director stores evidence originals as content-addressed
SQLite BLOBs alongside their custody records. After file selection, Director checks
the case again and stores the bytes and the custody record in one transaction.
The examination repository supplies the evidence IDs, case IDs and recorded hashes
that the file reader matches against each custody record.
Backup restoration verifies each original's size and
SHA-256 and rejects missing or corrupt originals before replacing the database.
The migration from external files uses the same checks and retains source files.

`AppSettingsStore` supplies the initial settings and allocates Lane identities.
`AppSettingsFile` reads `settings.json`, backs up corrupt input, and replaces
the file with `replaceFileSync` from `saika-platform`, which renames a flushed
temporary file over it. Both `replaceFileSync` and `replaceFile` apply the
existing file's permissions to the temporary file before writing its contents
unless the caller supplies a mode.
`SettingsDocument` normalizes fields and creates DTOs; `LegacySettingsBridge`
synchronizes electron-store values. Device migrations run before normalization.
Other services read the Lane ID, alias and number through the `LaneIdentity`
port, which reads those electron-store values: MQTT publication and command
handling do not read `settings.json`.
Saved Lane identity takes precedence over incoming settings, and omitted
preferences remain distinct from saved defaults.

JSON writes finish before compatibility values are updated; the two stores do not
share a transaction. `SettingsDocument` performs no I/O or identity allocation.

## Director Results

Director reads an event's current result list once per request through
`ResultListStateReader`: the RTS verification, the publication readiness derived
from it, the operational holds and the revision that an Official publication or a
Final declaration recorded, in one synchronous read transaction. Nothing in
that chain awaits, from the result readers and `EventDefinitionReader` to the board,
so result boards, Results Book sources, Vista snapshots and the publication and
declaration status built from one read describe the same revision without re-reading.
The Results Book needs only the recorded revision and approval. A board,
a printable list or a status query uses `ResultListStateReader.withSnapshot` to
read the verification, holds and journal or declaration in that transaction.
The publication status query reads the journal first. A relay printout also
ranks the relay within the same snapshot.
Reading the effective review settings skips the policy editor's permission check.
`PublicationReviewPolicyEditability` allows changes only for the event's own
Qualification or Final scope, until official publication or Final declaration.
Elimination and Individual events use the shared defaults.
A printed Qualification results list takes its results and the certification beneath
them from `PrintableResultLists`, which reads them with that state in one transaction.
`officialListState` alone decides whether the recorded Official revision is still the
current, approved and unheld list; the publication and declaration status, the boards
and the Results Book take its answer, and other modules ask `OfficialResultLists`
instead of reading the journal. Each publication journal rule is one function that a
command checks before it writes an entry and the replay checks on every stored entry.
For an existing preliminary publication, `officialProtestHolds` lists the reasons to
wait before publishing official results. The status view includes all the reasons.
Journal commands and replay refuse the first one.
Both result readers project a filed result with the steps in `ResultScoreProjection`:
the Jury correction's shots, then the scoring decisions and a wider-scoped
classification; each reader keeps its own ranking and revision. Every reader of a
filed result takes its series from `qualificationSeriesLayout`, the series its
definition declares (even series for older rows), or `finalSeriesLayout`.
For decimal scores, the unit check also accepts a series total that is the exact
sum of that series' filed shots, including floating-point rounding.
Both readers calculate score adjustments in integer tenths and report zero
adjustment for a result held for invalid score units. For a held Qualification
result, ranking, evidence checks and display all use the filed scores and
ranking evidence. A held Final retains the original shots in the display.
`FinalResultVerificationSource` includes outstanding issues for unranked and
classified finalists in the list checks, since they have no ranked check.
A damaged item of the filed Qualification ranking evidence keeps its position.
Readers use the score and series at that position, leaving the shot ID, decimal
evidence and inner ten unknown. Re-filing the same immutable result retains the
original evidence JSON.
Only a Qualification result list is published; a Final is declared. `resultKindOf`
decides from a competition type whether it files Qualification or Final results and
whether its subjects are Mixed Team pairs; mqtt files a finished competition with
`FileCompetitionResultsToken`. Its handler resolves the event definition once
and passes it to the selected filing. All filings index the relay assignments by
participant. Both Finals check their placing ledger with `finalPlacings`. A verified result names its subject kind
and the athlete's or pair's ID, so no consumer parses the stored `TEAM:` reference.
Qualification results and Vista's live ranking rank ties with one rule,
`rankWithTies`.

The Results Book module keeps one service and repository per workflow:
`ChampionshipOfficials` (the appointment ledger, which publication review rules also
read), `RecordClaimService`, `ResultsBookEditionService` (generation, signing, PDF
proof, certification and export) and `ResultsBookDistributionRegister` (withdrawals,
awards, transfer events and correction notices, whose order rules are domain
functions). The IPC module answers each command with the workspace that
`ResultsBookWorkspace` composes. `ResultsBookSource` reads the championship, its events
and entries, the Start List schedule and each event's result rows through readers of the
championship, start-lists and results modules; the award review asks score-corrections
and adjudication-cases for the corrections and roster requests it lists. Exports read a
stored edition through `storedResultsBookEditionSchema`, which parses every stored shape
and types the public fields and the HTML document, and save every format (JSON, HTML,
PDF) through `IResultsBookDocumentExporter`.

## Vista Display Data

Lane and Director expose optional, read-only display sources. Portable contracts
live at `@sasakiuri/saika-protocol/Vista`; the `vista-node` subpath contains Node
transport and discovery code and cannot be imported by renderers. Lane, Director
and Vista use `VistaListener` to replace the host and close it if saving its
settings fails. Each application controls the order of listener changes. Shutdown releases ports
even if binding finishes late. Each app owns its endpoint permissions, pairing
changes and rollback policy.

Lane supplies session histories; Director supplies assignments, standings, and
result snapshots. Vista uses the source's scores, rankings, publication state,
and target definitions. Sources provide complete snapshots so Vista can recover
missed updates after reconnecting.

Director's `DirectorVistaSource` answers the catalog and snapshot reads.
`VistaSourceRecorder` saves each competition from the MQTT control snapshots,
reading the saved subjects once per update, and archives a run before an
acknowledged reset. `VistaSnapshotAssembler` builds a subject's snapshot from the
result board and the official result projections with `VistaSnapshotProjector`.
Completed reserve transfers, an event's result rows and its event and participant
records are read through readers of the modules that own them.

Each display PC saves its screen configuration and snapshots. One operator PC
manages the local and paired displays. Settings, data synchronization, and rendering
acknowledgements are tracked separately. Saved displays remain available offline
and are rechecked against their source after reconnecting.

Pairing identifies sources and display PCs using secrets shown on each device.
Transport uses AES-256-GCM with identity and replay checks. Audience IPC is limited
to the selected display and rendering acknowledgement.

`VistaApplication` composes `SourceAcquisition`, which polls sources for the
selected subjects, `PeerController`, which sends settings to paired display PCs
through one queue per PC, and `DisplayServer`, which serves this PC's screens to
its controller. A failed catalog refresh leaves the latest valid catalog in
memory. After restarting, Vista uses the catalog saved at registration until
the source responds. Peer registration and removal wait for pending deliveries
to that PC. After a confirmed release, Vista removes the saved peer and clears
its cached screen and delivery state. Local and remote requests to apply or remove a screen use
`LocalScreens` to persist the change before opening or closing its audience window. `OutputWindows`
owns the windows. Renderers refetch when the state they display changes.
Vista's screen schema, selection policy, editor and paging code use
`SCREEN_VIEWS` in `src/shared/model.ts` for each view's label, ordering,
source requirement and single-slot layout. Main checks the actual source
when applying a selection. The editor can also recognize a saved ranking.

State changes are serialized and published after persistence. Source updates arriving
during a save are collected into the next write, with validation and authority checks
performed when that write reaches the transaction queue. Unsupported document
versions or invalid settings prevent startup and leave the file intact. Saved
snapshots are validated individually so valid subjects remain usable; invalid
originals are retained. Restored results stay unconfirmed until the source responds.

See the [Vista guide](packages/saika-vista/README.md) for pairing, ports, startup,
and recovery. The [venue test requirements](packages/saika-docs/vista/REQUIREMENTS.md)
describe the pending 100-lane, 12-hour hardware validation.

## Security and Errors

Desktop renderer windows disable Node integration and use context isolation and
sandboxed preload scripts. Every window denies new windows and navigation away
from its page. Lane and Vista apply `protectWindow` from `saika-platform`, which
also refuses webviews and permission requests. Renderer code accesses local
services through the declared IPC bridge. The `electron` preset of
`@sasakiuri/eslint-config` keeps Node.js builtins and main-process modules out of
renderer and preload code in all three applications. The applications also
apply the renderer import restrictions to shared IPC code.

Lane, Director and Vista write uncaught main-process failures to their log
files. Lane and Vista record them with `recordCrashes` from `saika-platform` and
keep Electron's error dialog; Director logs them, shows its own error and exits.

Lane's domain errors carry a code, message, severity, and metadata.
`ErrorCatalog` in the main process creates them from one definition per code.
`toIpcError` from `saika-ipc` serializes errors at the process boundary in Lane
and Director: domain errors keep their code and metadata, other errors become
`UNKNOWN_ERROR`, and packaged builds omit stack traces. Renderer services expose
the code and metadata through `ServiceError` for callers to handle.

## Documentation Site

Saika Docs renders Markdown with Next.js App Router. Document parsing, search,
components, and routes live in separate layers. The site supports server hosting
and static export, with sanitized Markdown, Japanese search, diagrams, and PDF
output. The single-file HTML, PDF and Pandoc manuals use `bookAnchors` to
prefix heading IDs with the chapter ID and resolve links to the correct chapter.
The [site development guide](docs/reference-nextjs.md) covers commands,
configuration, generated content, and deployment checks.

## Design Rationale

[Design notes](docs/adr/README.md) retain the reasons for selected design choices.
