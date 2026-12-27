/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: 'dependency-cruiser/configs/recommended',
  forbidden: [
    {
      name: 'update-transitions-are-portable',
      comment: 'Update state transitions and release normalization are independent of the updater and its runtime.',
      severity: 'error',
      from: { path: '^src/(updateTransitions|releaseInfo)\\.ts$' },
      to: { pathNot: '^src/(state|releaseInfo)\\.ts$' },
    },
    {
      name: 'renderer-safe-root',
      comment:
        'Renderers import the root export: update state and error summaries depend only on each other and Zod, ' +
        'never on Electron, electron-updater, Node builtins or the main-process service.',
      severity: 'error',
      from: { path: '^src/(index|state|errorSummary)\\.ts$' },
      to: { pathNot: ['^src/(state|errorSummary)\\.ts$', '(^|/)node_modules/zod/'] },
    },
    {
      name: 'preload-safe-ipc',
      comment: 'Shared update procedures may import update state and the portable IPC contract definitions.',
      severity: 'error',
      from: { path: '^src/ipc\\.ts$' },
      to: { pathNot: ['^src/state\\.ts$', '^\\.\\./saika-ipc/src/index\\.ts$'] },
    },
    {
      name: 'renderer-hook',
      comment:
        'The renderer export runs in renderers: it uses React and the update state only, never Electron, ' +
        'electron-updater, Node builtins or the main-process service.',
      severity: 'error',
      from: { path: '^src/renderer\\.ts$' },
      to: { pathNot: ['^src/state\\.ts$', '(^|/)node_modules/(react|zod)/'] },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    enhancedResolveOptions: {
      extensions: ['.ts', '.js', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default'],
    },
  },
};
