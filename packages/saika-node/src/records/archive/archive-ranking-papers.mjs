// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Pure comparison of filed team papers under two issued editions (archive.mjs compare-ranking-papers).
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { validateRecord } from '../../wire.mjs';

import { affectedSelectionPapers } from './archive-selection-dependencies.mjs';

function indexRows(rows, key, label) {
  const indexed = new Map();
  for (const row of rows) {
    if (indexed.has(row[key])) throw new Error('Duplicate ' + label + ' in ranking paper');
    indexed.set(row[key], row);
  }
  return indexed;
}

function readPaper(bytes, edition, entries) {
  const paper = validateRecord('FiledTeamStandings', parseWireJson(bytes));
  if (
    paper.scopeId !== edition.scopeId ||
    paper.publicationId !== edition.publicationId ||
    paper.documentDigest !== edition.issuedDocumentDigest
  )
    throw new Error('Team paper cites a different scope or issued document');
  const teams = indexRows(paper.teams, 'teamId', 'team');
  for (const team of teams.values()) {
    const members = indexRows(team.members, 'entryId', 'member');
    for (const member of members.values()) {
      if (entries.get(member.entryId)?.resultRevisionId !== member.resultRevisionId)
        throw new Error('Team member result revision is absent from the cited individual table');
    }
  }
  return { teams, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
}

export function compareRankingPapers(original, latest, teamPapers, selections) {
  const beforeEntries = indexRows(original.rows.values(), 'entryId', 'individual entry');
  const afterEntries = indexRows(latest.rows.values(), 'entryId', 'individual entry');
  const first = readPaper(teamPapers[0], original.assessment, beforeEntries);
  const last = readPaper(teamPapers[1], latest.assessment, afterEntries);
  const individuals = [];
  for (const entryId of new Set([...beforeEntries.keys(), ...afterEntries.keys()])) {
    const before = beforeEntries.get(entryId) ?? null;
    const after = afterEntries.get(entryId) ?? null;
    if (
      before?.resultRevisionId !== after?.resultRevisionId ||
      before?.rank !== after?.rank ||
      before?.reportedTotal !== after?.reportedTotal ||
      before?.sourceDigest !== after?.sourceDigest
    )
      individuals.push({ entryId, before, after });
  }
  const changedEntries = new Set(individuals.map((row) => row.entryId));
  const teams = [];
  const incompleteTeams = [];
  for (const teamId of new Set([...first.teams.keys(), ...last.teams.keys()])) {
    const before = first.teams.get(teamId) ?? null;
    const after = last.teams.get(teamId) ?? null;
    const editions = [before, after].filter(Boolean);
    if (editions.some((t) => t.rank === null || t.totalX10 === null || !t.members.length)) incompleteTeams.push(teamId);
    const affectedEntries = [
      ...new Set(editions.flatMap((t) => t.members.map((m) => m.entryId)).filter((id) => changedEntries.has(id))),
    ];
    const members = (team) => team && new Map(team.members.map((m) => [m.entryId, m.resultRevisionId]));
    if (
      before?.rank !== after?.rank ||
      before?.totalX10 !== after?.totalX10 ||
      !isDeepStrictEqual(members(before), members(after)) ||
      affectedEntries.length
    )
      teams.push({ teamId, before, after, affectedEntries });
  }
  if (selections) {
    for (const paper of selections) {
      if (!paper.entryIds.length && !paper.teamIds.length && !paper.parentSelectionIds.length)
        throw new Error('Selection paper contains no declared source');
      if (
        paper.scopeId !== original.assessment.scopeId ||
        paper.publicationId !== original.assessment.publicationId ||
        paper.documentDigest !== original.assessment.issuedDocumentDigest ||
        paper.teamPaperDigest !== first.digest
      )
        throw new Error('Selection dependency cites a different edition of the ranking papers');
      if (paper.entryIds.some((id) => !beforeEntries.has(id)) || paper.teamIds.some((id) => !first.teams.has(id)))
        throw new Error('Selection dependency is absent from the cited ranking papers');
    }
  }
  return {
    ...(selections && {
      reviewedSelectionCount: selections.length,
      affectedSelections: affectedSelectionPapers(selections, changedEntries, new Set(teams.map((t) => t.teamId))),
    }),
    state: 'PAPERS_COMPARED',
    originalPaperDigest: first.digest,
    revisedPaperDigest: last.digest,
    individuals,
    teams,
    incompleteTeams,
  };
}
