// Renderer feature files by path shape: a component (capitalized .tsx, also the window roots directly under
// presentation/), a module (lower-case .ts; hooks are use*.ts, barrels index.ts) and a container (a *Panel, *Screen,
// *View or *Workspace component). Feature subfolders (such as components/) follow the same shapes. Rule modules may use all of
// src/shared, which `no-shared-to-process-specific-code` keeps free of main and renderer code.
const featureView = '^src/renderer/presentation/(?:[A-Z][^/]*|features/.+/[A-Z][^/]*)\\.tsx$';
const featureModule = '^src/renderer/presentation/features/.+/[a-z][^/]*\\.ts$';
const hookOrBarrel = '/(use[A-Z][^/]*|index)\\.ts$';
const container = '(Panel|Screen|View|Workspace)\\.tsx$';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: 'dependency-cruiser/configs/recommended',
  forbidden: [
    // Renderer conventions by path shape, so that new feature files are checked without editing this file.
    {
      name: 'no-feature-view-to-services',
      comment:
        'Feature views receive state and commands from hooks; only hooks call renderer services and read domain or system stores.',
      severity: 'error',
      from: { path: featureView },
      to: { path: '^src/renderer/(services/|presentation/stores/(domain|system)/)' },
    },
    {
      name: 'no-feature-module-to-views',
      comment: 'Hooks and pure modules (state, commands, rules) do not depend on the components that render them.',
      severity: 'error',
      from: { path: featureModule, pathNot: '/index\\.ts$' },
      to: { path: '^src/renderer/.*\\.tsx$' },
    },
    {
      name: 'no-feature-policy-to-runtime',
      comment:
        'Pure feature modules (rules, formatting, planning, drafts, builders) depend on no services, events, hooks or stores.',
      severity: 'error',
      from: { path: featureModule, pathNot: hookOrBarrel },
      to: { path: '^src/renderer/(services/|events/|presentation/(hooks/|stores/))' },
    },
    {
      name: 'no-feature-rules-to-runtime',
      comment:
        'Rules, presentation, types, formatting and planning modules depend only on process-neutral shared code, shared renderer helpers and their own feature.',
      severity: 'error',
      from: {
        path: '^src/renderer/presentation/features/([^/]+)/[a-z][^/]*(Rules|Presentation|Types|Formatting|Planning)\\.ts$',
      },
      to: {
        path: '^src/(main|renderer|preload)/',
        pathNot: [
          '^src/renderer/presentation/features/$1/[a-z][^/]*\\.ts$',
          '^src/renderer/presentation/features/shared/.+/[a-z][^/]*\\.ts$',
        ],
      },
    },
    {
      name: 'no-feature-part-to-state-hook',
      comment:
        'Forms and sub-views receive state and commands from their container instead of running its state hook; only a component runs a hook of its own name (X.tsx, useX.ts). A part that reaches back into its container is a cycle (no-circular).',
      severity: 'error',
      from: { path: '^src/renderer/presentation/features/([^/]+)/(.*/|)([A-Z][^/]*)\\.tsx$', pathNot: container },
      to: {
        path: '^src/renderer/presentation/features/$1/(.*/|)use[A-Z][^/]*\\.ts$',
        pathNot: '^src/renderer/presentation/features/$1/(.*/|)use$3\\.ts$',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'no-shared-renderer-to-features',
      comment: 'Shared renderer code serves every feature, so it depends on none of them.',
      severity: 'error',
      from: { path: '^src/renderer/presentation/(features/shared/|hooks/|stores/|formatters/)' },
      to: { path: '^src/renderer/presentation/features/', pathNot: '^src/renderer/presentation/features/shared/' },
    },
    {
      name: 'no-mqtt-collaborator-to-coordinator',
      comment:
        'Focused MQTT components use consumer-owned ports, not the competition coordinator; only the IPC handler factories (create*) and command-bus registrations (register*) drive it.',
      severity: 'error',
      from: {
        path: '^src/main/modules/mqtt/application/',
        pathNot: '^src/main/modules/mqtt/application/(DirectorMqttService|create[A-Za-z]+|register[A-Za-z]+)\\.ts$',
      },
      to: { path: '^src/main/modules/mqtt/application/DirectorMqttService\\.ts$' },
    },
    {
      name: 'no-mqtt-workflows-to-runtime-owners',
      comment:
        'Command workflows (*Commands) use their ports; the coordinator owns queues, connection, state and dispatch.',
      severity: 'error',
      from: { path: '^src/main/modules/mqtt/application/[A-Z][A-Za-z]*Commands\\.ts$' },
      to: {
        path: '^src/main/shared-infra/operations/|^src/main/modules/mqtt/(domain/IMqttTransport|application/(DirectorMqttConnection|DirectorMqttState|DirectorLaneReadiness|MqttCommandDispatcher|CompetitionExpiryScheduler|LaneHardwareMonitor))\\.ts$',
      },
    },
    {
      name: 'no-mqtt-application-to-adapters-or-registration',
      comment: 'MQTT application components depend on transport ports and application contracts.',
      severity: 'error',
      from: { path: '^src/main/modules/mqtt/application/' },
      to: { path: '^src/main/modules/mqtt/(infra/|mqtt\\.module\\.ts$)' },
    },
    {
      name: 'no-cross-module-infra',
      comment:
        'A feature reaches another feature through its public surface or the composition root, never its infra/ adapters.',
      severity: 'error',
      from: { path: '^src/main/modules/([^/]+)/' },
      to: { path: '^src/main/modules/[^/]+/infra/', pathNot: '^src/main/modules/$1/' },
    },
    {
      name: 'module-registration-in-composition',
      comment: 'Only the startup catalog imports module definitions. Feature exports stay usable before startup.',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/main/composition/modules\\.ts$' },
      to: { path: '^src/main/modules/[^/]+/[^/]+\\.module\\.ts$' },
    },
    {
      name: 'no-feature-to-bootstrap',
      comment: 'Feature modules must not depend on application construction or startup.',
      severity: 'error',
      from: { path: '^src/main/modules/' },
      to: {
        path: '^src/main/(composition/|main\\.ts$)',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'no-renderer-runtime-to-contract-barrel',
      comment:
        'The barrel is for types. A schema value imported through it would bundle every contract into the renderer; import the value from its contract file.',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: '^src/shared/ipc/contracts/index\\.ts$', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-renderer-to-main',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: '^src/main/' },
    },
    {
      name: 'no-main-to-renderer',
      severity: 'error',
      from: { path: '^src/main/' },
      to: { path: '^src/renderer/' },
    },
    {
      name: 'no-preload-to-main',
      severity: 'error',
      from: { path: '^src/preload/' },
      to: { path: '^src/main/' },
    },
    {
      name: 'no-preload-to-renderer',
      severity: 'error',
      from: { path: '^src/preload/' },
      to: { path: '^src/renderer/' },
    },
    {
      name: 'no-shared-to-process-specific-code',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/(main|renderer)/' },
    },
    {
      name: 'no-domain-to-infra',
      severity: 'error',
      from: { path: '^src/main/modules/[^/]+/domain/' },
      to: { path: '^src/main/modules/[^/]+/infra/' },
    },
    {
      name: 'no-domain-to-application',
      severity: 'error',
      from: { path: '^src/main/modules/[^/]+/domain/' },
      to: { path: '^src/main/modules/[^/]+/application/' },
    },
    {
      name: 'no-application-to-infra',
      severity: 'error',
      from: { path: '^src/main/modules/[^/]+/application/' },
      to: { path: '^src/main/modules/[^/]+/infra/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-circular',
      comment: 'Keep dependencies acyclic, including type-only imports and re-exports.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-dev-deps-in-src',
      severity: 'error',
      from: { path: '^src/' },
      to: { dependencyTypes: ['npm-dev'] },
    },
    {
      name: 'no-orphans',
      severity: 'warn',
      from: {
        orphan: true,
        pathNot: ['\\.(test|spec)\\.tsx?$', '\\.d\\.ts$', '\\.css$', '\\.module\\.css$'],
      },
      to: {},
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    includeOnly: { path: '^src/' },
    exclude: { path: ['\\.(test|spec)\\.ts$', '\\.d\\.ts$'] },
    moduleSystems: ['es6'],
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
      mainFields: ['module', 'main', 'types'],
    },
    builtInModules: { add: ['electron'] },
  },
};
