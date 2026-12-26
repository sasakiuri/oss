// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { VistaApplication } from '../src/main/VistaApplication';

import { afterTest, cleanUp, desktopPort, pausePolling, temporaryDirectory } from './applicationFixtures';
import { apply, display, document, frame } from './vista-v1.json';

// Fixed v0.4.3 documents and display requests. Do not generate them with the current schemas.
afterEach(cleanUp);

async function restore(saved: typeof document | typeof display) {
  const directory = await temporaryDirectory('vista-v1-');
  const path = join(directory, 'vista.json');
  await writeFile(path, JSON.stringify(saved));
  const app = await VistaApplication.start(directory, desktopPort());
  afterTest(() => app.stop());
  const { display: server } = await pausePolling(app);
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
    ...saved,
    generation: saved.generation + 1,
    port: app.state.document.port,
  });
  return { app, server };
}

it('loads the released controller document and restores its saved subject', async () => {
  const { app } = await restore(document);
  expect(app.state.snapshotErrors()).toBeNull();
  expect(app.state.getEntries()).toEqual([{ ...document.snapshots[0], state: 'saved' }]);
});

it('loads a paired display and accepts the released apply and frame bodies', async () => {
  const { app, server } = await restore(display);
  await server.handle('POST', '/vista/v1/display/apply', apply);
  expect(app.state.document.screens).toEqual([apply.config]);
  await server.handle('POST', '/vista/v1/display/frame', frame);
  expect(app.state.snapshotErrors()).toBeNull();
  expect(app.state.getEntries()).toEqual([{ ...frame.entries[0], receivedAt: expect.any(Number) }]);
});
