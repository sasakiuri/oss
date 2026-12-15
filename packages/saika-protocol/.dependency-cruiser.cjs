// Node-only subpaths: `vista-node` and the `v3-node/*` modules. Renderers must not import them.
const nodeOnly = '^src/(?:vista|v3)-node(?:\\.ts$|/)';
// The generated v3 wire types, imported for types only.
const wireTypes = '^contracts/v3/wire\\.ts$';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: 'dependency-cruiser/configs/recommended',
  forbidden: [
    {
      name: 'protocol-dependencies',
      comment: 'Wire contracts may depend only on other contracts and Zod, never on application or runtime code.',
      severity: 'error',
      from: { path: '^src/', pathNot: nodeOnly },
      to: { pathNot: ['^src/', '(^|/)node_modules/zod/', wireTypes] },
    },
    {
      name: 'node-transport-dependencies',
      comment: 'Node-only subpaths use only Node builtins, portable contracts and each other.',
      severity: 'error',
      from: { path: nodeOnly },
      to: { pathNot: ['^src/Vista\\.ts$', '^src/v3/', nodeOnly, wireTypes], dependencyTypesNot: ['core'] },
    },
    {
      name: 'wire-contracts-stay-portable',
      severity: 'error',
      from: { path: '^src/', pathNot: nodeOnly },
      to: { path: nodeOnly },
    },
    {
      name: 'wire-types-are-type-only',
      comment: 'contracts/v3/wire.ts is generated from the schema and declares types only.',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: wireTypes, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'no-orphans',
      comment: 'Package entry points are reached through package.json exports, not from other modules.',
      severity: 'warn',
      from: { orphan: true, pathNot: ['\\.d\\.ts$', '^src/(?:index|vista-node|v3(?:-node)?/[^/]+)\\.ts$'] },
      to: {},
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    // Runtime modules import each other by package subpath (see README), resolved through `exports`.
    enhancedResolveOptions: {
      extensions: ['.ts', '.js', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default'],
    },
  },
};
