// Layers of src/ (README, "Source layout"). Library modules live in directories; the top of src/ holds the
// command-line tools, worker and browser scripts, the self-hashed files and the modules those files import by
// relative path. Top-level modules are assigned to a layer by the lists below.
//
// .dependency-cruiser-known-violations.json records the dependencies that predate these rules: the result
// grant digest in app/auth.mjs used by final certification, two response builders the routes import from
// records, the remand check in the case store, and four imports between procedures and archive readers
// outside the named readers. Remove an entry when its dependency goes; never add one for new code.

// The wire contract and digest helpers every layer uses.
const base = '^src/(wire|procedure-validation)\\.mjs$';
// Record modules pinned to the top of src/: the self-hashed files and the modules they import by relative path.
const pinnedRecords =
  '^src/(authority-registry|rule-manifest|qualification-standings|preliminary-standings|venue-bulletin|' +
  'archived-result-inputs|archive-map-reader|archive-map-worker|archive-scope-review|archive-source-index|' +
  'archive-observation-assessment|archive-reading-comparison|archive-ruling-papers)\\.mjs$';
// Command-line tools that library modules also import, until their library part moves into a layer.
const recordTools = '^src/(publication-source|exhibition-timing|office-closeout|official-result-export)\\.mjs$';
const appTools = '^src/enrollment\\.mjs$';
const records = ['^src/records/', '^src/venue-sync/(?!status\\.mjs$)', pinnedRecords, recordTools];
const archive = '^src/records/archive/|^src/(archive-[^/]+|archived-result-inputs)\\.mjs$';
const procedures = '^src/records/procedures/';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: 'dependency-cruiser/configs/recommended',
  forbidden: [
    {
      name: 'base-stands-alone',
      comment: 'The wire contract and digest helpers depend on no other module of the Node.',
      severity: 'error',
      from: { path: base },
      to: { path: '^src/', pathNot: base },
    },
    {
      name: 'ledger-stands-alone',
      comment: 'The ledger format, transactions and file handling know no records, application or HTTP code.',
      severity: 'error',
      from: { path: '^src/ledger/' },
      to: { path: '^src/', pathNot: ['^src/ledger/', base] },
    },
    {
      name: 'client-stands-alone',
      comment: 'The office client is used by desk tools and records; it reaches the Node only over HTTPS.',
      severity: 'error',
      from: { path: '^src/client/' },
      to: { path: '^src/', pathNot: ['^src/client/', base] },
    },
    {
      name: 'records-below-app',
      comment:
        'Records, procedures and the venue exchange do not import the application or HTTP layer. Tools that are ' +
        'also libraries run their main through app/cli.mjs.',
      severity: 'error',
      from: { path: records },
      to: { path: '^src/(app|http)/', pathNot: '^src/app/cli\\.mjs$' },
    },
    {
      name: 'app-below-http',
      severity: 'error',
      from: { path: ['^src/app/', appTools] },
      to: { path: '^src/http/' },
    },
    {
      name: 'http-through-app',
      comment: 'HTTP routes reach records through the application (NodeStore and the roles registry).',
      severity: 'error',
      from: { path: '^src/http/' },
      to: { path: '^src/', pathNot: ['^src/(http|app|ledger)/', base] },
    },
    {
      name: 'no-entry-point-imports',
      comment: 'Library modules do not import command-line tools, workers or scripts, except the listed tools.',
      severity: 'error',
      from: { path: '^src/[^/]+/', pathNot: '^src/venue-sync/status\\.mjs$' },
      to: {
        path: ['^src/[^/]+\\.mjs$', '^src/venue-sync/status\\.mjs$'],
        pathNot: [base, pinnedRecords, recordTools, appTools],
      },
    },
    {
      name: 'case-records-below-procedures',
      comment: 'Case receipts, entries and uploads do not depend on procedures or archive readers.',
      severity: 'error',
      from: { path: '^src/records/(cases|evidence)/' },
      to: { path: [procedures, archive] },
    },
    {
      name: 'procedures-read-named-archive-readers',
      comment:
        'Procedures read archived records only through archive-issued-decision, archive-publication and ' +
        'archive-selection.',
      severity: 'error',
      from: { path: procedures },
      to: { path: archive, pathNot: '/archive-(issued-decision|publication|selection)\\.mjs$' },
    },
    {
      name: 'archive-below-procedures',
      comment: 'Archive readers do not depend on procedure modules.',
      severity: 'error',
      from: { path: archive },
      to: { path: procedures },
    },
    {
      name: 'no-orphans',
      comment: 'Top-level modules are entry points; every library module is imported.',
      severity: 'error',
      from: { orphan: true, pathNot: ['^src/[^/]+\\.mjs$', '^src/venue-sync/status\\.mjs$', '\\.d\\.ts$'] },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // The protocol's runtime modules are imported by package subpath, resolved through `exports`.
    enhancedResolveOptions: {
      extensions: ['.mjs', '.js', '.json'],
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default'],
    },
  },
};
