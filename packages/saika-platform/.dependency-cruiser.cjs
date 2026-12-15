/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: 'dependency-cruiser/configs/recommended',
  forbidden: [
    {
      name: 'platform-dependencies',
      comment:
        'Main-process parts use only Electron, Node builtins and Zod, never application, IPC contract or protocol ' +
        'code. Each module is its own entry point.',
      severity: 'error',
      from: { path: '^src/' },
      to: { pathNot: '(^|/)node_modules/zod/', dependencyTypesNot: ['core'] },
    },
    {
      name: 'no-orphans',
      comment: 'Each module is reached through package.json exports.',
      severity: 'warn',
      from: { orphan: true, pathNot: ['\\.d\\.ts$', '^src/[^/]+\\.ts$'] },
      to: {},
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    enhancedResolveOptions: { extensions: ['.ts', '.js', '.json'] },
    builtInModules: { add: ['electron'] },
  },
};
