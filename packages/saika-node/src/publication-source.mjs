// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Registers a Director database as the meet's publication source (README, "Check a distributed publication").
import { parseArgs } from 'node:util';

import { runCli } from './app/cli.mjs';
import { registerPublicationSource } from './records/results/director-publication-source.mjs';

runCli(import.meta.main, async () => {
  const { values } = parseArgs({ options: { database: { type: 'string' }, meet: { type: 'string' } } });
  if (!values.database || !values.meet) throw new Error('Use --database DIRECTOR_DATABASE --meet CHAMPIONSHIP_UUID.');
  console.log(
    JSON.stringify({ directorPublicationSource: registerPublicationSource(values.database, values.meet) }, null, 2),
  );
});
