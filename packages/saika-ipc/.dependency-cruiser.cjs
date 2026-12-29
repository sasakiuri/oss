const zod = '(^|/)node_modules/zod/';
const contractModules = '^src/(contracts|bridgeTypes)\\.ts$';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: 'dependency-cruiser/configs/recommended',
  forbidden: [
    {
      name: 'contracts-stay-portable',
      comment: 'The shared definitions and renderer initialization depend only on Zod.',
      severity: 'error',
      from: { path: '^src/(contracts|responseSchemas|renderer)\\.ts$' },
      to: { pathNot: zod },
    },
    {
      name: 'portable-root',
      comment: 'The public entry point exposes only portable contracts, types and response schemas.',
      severity: 'error',
      from: { path: '^src/index\\.ts$' },
      to: { pathNot: '^src/(contracts|bridgeTypes|responseSchemas)\\.ts$' },
    },
    {
      name: 'bridge-types-use-contracts',
      severity: 'error',
      from: { path: '^src/bridgeTypes\\.ts$' },
      to: { pathNot: ['^src/contracts\\.ts$', zod] },
    },
    {
      name: 'bridge-types-have-no-runtime',
      severity: 'error',
      from: { path: '^src/bridgeTypes\\.ts$' },
      to: { dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'preload-bridge-stays-portable',
      comment: 'The preload accepts ipcRenderer from its host and needs no response schemas.',
      severity: 'error',
      from: { path: '^src/preload\\.ts$' },
      to: { pathNot: contractModules },
    },
    {
      name: 'main-dependencies',
      comment: 'The main-process subpath uses only the contracts and Electron.',
      severity: 'error',
      from: { path: '^src/(main|procedureRegistry|procedureResponses)\\.ts$' },
      to: {
        pathNot: [
          '^electron$',
          '^src/(contracts|bridgeTypes|responseSchemas|procedureRegistry|procedureResponses)\\.ts$',
        ],
      },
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
