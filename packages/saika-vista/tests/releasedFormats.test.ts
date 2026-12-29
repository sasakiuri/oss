// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { AtomicStore } from '../src/main/AtomicStore';
import { DocumentSchema, newDocument } from '../src/main/document';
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

const source = document.sources[0]!;
const peer = document.peers[0]!;
const screen = peer.desired[0]!;
it.each([
  { issue: 'duplicate source', sources: [source, { ...source, endpoint: 'http://127.0.0.1:7445' }] },
  { issue: 'catalog for a different source', sources: [{ ...source, id: 'other-source' }] },
  {
    issue: 'display as a score source',
    sources: [{ ...source, catalog: { ...source.catalog, identity: { ...source.catalog.identity, kind: 'display' } } }],
  },
  { issue: 'duplicate saved identity', sourceIdentities: [...document.sourceIdentities, ...document.sourceIdentities] },
  { issue: 'display as a saved source identity', sourceIdentities: [{ ...source.catalog.identity, kind: 'display' }] },
  { issue: 'duplicate display PC', peers: [peer, { ...peer, endpoint: 'http://127.0.0.1:7446' }] },
  { issue: 'duplicate requested screen', peers: [{ ...peer, desired: [screen, { ...screen, revision: 2 }] }] },
])('preserves the original file on a $issue', async ({ issue: _issue, ...changes }) => {
  const directory = await temporaryDirectory('vista-inconsistent-');
  const path = join(directory, 'vista.json');
  const raw = JSON.stringify({ ...document, ...changes });
  await writeFile(path, raw);
  await expect(new AtomicStore(path, DocumentSchema).read(newDocument)).rejects.toThrow('file was not changed');
  expect(await readFile(path, 'utf8')).toBe(raw);
});

it('retains pending display requests even when they compete for a monitor', () => {
  const desired = [screen, { ...screen, id: 'pending' }];
  const saved = { ...document, peers: [{ ...peer, desired }] };
  expect(DocumentSchema.parse(saved)).toEqual(saved);
});

it('loads a paired display and accepts the released apply and frame bodies', async () => {
  const { app, server } = await restore(display);
  await server.handle('POST', '/vista/v1/display/apply', apply);
  expect(app.state.document.screens).toEqual([apply.config]);
  await server.handle('POST', '/vista/v1/display/frame', frame);
  expect(app.state.snapshotErrors()).toBeNull();
  expect(app.state.getEntries()).toEqual([{ ...frame.entries[0], receivedAt: expect.any(Number) }]);
});
