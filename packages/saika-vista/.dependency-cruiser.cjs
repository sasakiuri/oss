/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: 'dependency-cruiser/configs/recommended',
  forbidden: [
    // === Process boundary rules ===
    {
      name: 'no-renderer-to-main',
      comment: 'renderer/ reaches the main process through the preload bridge.',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: '^src/main/' },
    },
    {
      name: 'no-main-to-renderer',
      comment: 'main/ must not import from renderer/',
      severity: 'error',
      from: { path: '^src/main/' },
      to: { path: '^src/renderer/' },
    },
    {
      name: 'no-preload-to-main',
      comment: 'preload/ must not import from main/',
      severity: 'error',
      from: { path: '^src/preload/' },
      to: { path: '^src/main/' },
    },
    {
      name: 'no-preload-to-renderer',
      comment: 'preload/ must not import from renderer/',
      severity: 'error',
      from: { path: '^src/preload/' },
      to: { path: '^src/renderer/' },
    },
    {
      name: 'no-shared-to-main',
      comment: 'shared/ must not import from main/',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/main/' },
    },
    {
      name: 'no-shared-to-renderer',
      comment: 'shared/ must not import from renderer/',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/renderer/' },
    },
    {
      name: 'no-shared-to-preload',
      comment: 'shared/ must not import from preload/',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/preload/' },
    },

    // === Override recommended no-circular to allow type-only cycles ===
    {
      name: 'no-circular',
      comment: 'Override recommended rule: allow type-only circular dependencies',
      severity: 'ignore',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-circular-runtime',
      comment: 'No circular dependencies (type-only imports are allowed)',
      severity: 'error',
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
    {
      name: 'no-dev-deps-in-src',
      comment: 'src/ must not import from npm devDependencies',
      severity: 'error',
      from: { path: '^src/' },
      to: { dependencyTypes: ['npm-dev'] },
    },
    {
      name: 'no-orphans',
      comment: 'Warn on orphan files',
      severity: 'warn',
      from: { orphan: true, pathNot: ['\\.(test|spec)\\.tsx?$', '\\.d\\.ts$', '\\.css$'] },
      to: {},
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    includeOnly: { path: '^src/' },
    exclude: { path: ['\\.(test|spec)\\.tsx?$', '\\.d\\.ts$'] },
    moduleSystems: ['es6'],
    enhancedResolveOptions: {
      extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
      mainFields: ['module', 'main', 'types'],
    },
    builtInModules: { add: ['electron'] },
  },
};
