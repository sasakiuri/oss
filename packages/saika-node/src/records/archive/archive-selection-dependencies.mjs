// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on a verified archive snapshot (archive.mjs compare-ranking-papers).
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { validateRecord } from '../../wire.mjs';
import { BlobStore, wireDocumentBytes } from '../evidence/blob-store.mjs';

export function affectedSelectionPapers(papers, changedEntries, changedTeams) {
  const byId = new Map(),
    children = new Map(),
    remaining = new Map(),
    ready = [],
    affected = new Set(),
    result = [];
  for (const paper of papers) {
    if (byId.has(paper.selectionId)) throw new Error('Duplicate selection in the filed register');
    byId.set(paper.selectionId, paper);
    children.set(paper.selectionId, []);
    remaining.set(paper.selectionId, paper.parentSelectionIds.length);
    if (!paper.parentSelectionIds.length) ready.push(paper.selectionId);
  }
  for (const paper of papers) {
    for (const id of paper.parentSelectionIds) {
      const next = children.get(id);
      if (!next) throw new Error('Missing parent selection in the filed register');
      next.push(paper.selectionId);
    }
  }
  for (let i = 0; i < ready.length; i++) {
    const id = ready[i],
      paper = byId.get(id);
    const affectedEntries = paper.entryIds.filter((entry) => changedEntries.has(entry));
    const affectedTeams = paper.teamIds.filter((team) => changedTeams.has(team));
    const affectedParents = paper.parentSelectionIds.filter((parent) => affected.has(parent));
    if (affectedEntries.length || affectedTeams.length || affectedParents.length) {
      affected.add(id);
      result.push({
        selectionId: id,
        source: paper.source,
        commencement: paper.commencement,
        affectedEntries,
        affectedTeams,
        affectedParents,
      });
    }
    for (const child of children.get(id)) {
      const count = remaining.get(child) - 1;
      remaining.set(child, count);
      if (count === 0) ready.push(child);
    }
  }
  if (ready.length !== papers.length) throw new Error('Dependency cycle in the filed selection register');
  return result;
}

export function readFiledSelectionPapers(db, { workspaceId, meetId }, indexBytes) {
  const index = validateRecord('FiledSelectionDossier', parseWireJson(indexBytes));
  const blobs = new BlobStore(db, { readOnly: true });
  const lookup = db.prepare(
    'SELECT owner,scope,expected_digest,state FROM blob_uploads WHERE workspace=? AND upload_id=?',
  );
  function original(ref, type) {
    const row = lookup.get(workspaceId, ref.uploadId);
    const scope = row && JSON.parse(row.scope);
    if (row?.state !== 'VERIFIED' || row.expected_digest !== ref.documentDigest || scope.meetId !== meetId)
      throw new Error('Selection paper differs from its verified upload');
    const bytes = wireDocumentBytes(blobs.content(workspaceId, row.owner, ref.documentDigest, scope));
    if (!bytes) throw new Error('The filed selection paper exceeds the wire record size limit');
    const paper = validateRecord(type, parseWireJson(bytes));
    return { paper, source: ref };
  }
  return index.selections.map((entry) => {
    const { paper, source } = original(entry.paper, 'FiledSelectionDependencies');
    let commencement = { status: 'UNKNOWN' };
    if (entry.commencement) {
      const minutes = original(entry.commencement, 'FiledSelectionCommencement');
      if (
        minutes.paper.selectionId !== paper.selectionId ||
        minutes.paper.scopeId !== paper.scopeId ||
        minutes.paper.selectionDocumentDigest !== source.documentDigest
      )
        throw new Error('Commencement record cites a different selection paper');
      commencement = { status: minutes.paper.status, observedAt: minutes.paper.observedAt, source: minutes.source };
    }
    return { ...paper, source, commencement };
  });
}
