// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Pure comparison of filed team papers under two issued editions (archive.mjs compare-ranking-papers).
import { createHash } from 'node:crypto';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { validateRecord } from '../../wire.mjs';

import { affectedSelectionPapers } from './archive-selection-dependencies.mjs';

/**
 * @typedef {Pick<import('../results/printed-results.mjs').QualificationRow, 'entryId'|'rank'|'resultRevisionId'|'reportedTotal'|'sourceDigest'>} RankedEntry
 * @typedef {import('@sasakiuri/saika-protocol/v3').FiledTeamStandings['teams'][number]} FiledTeam
 * @typedef {{scopeId:string, publicationId:string, issuedDocumentDigest:string}} Edition
 * @typedef {{rows:ReadonlyMap<string,RankedEntry>, assessment:Edition}} Standing
 */

/**
 * @template {string} Key
 * @template {Record<Key,string>} Row
 * @param {Iterable<Row>} rows
 * @param {Key} key
 * @param {string} label
 * @returns {Map<string,Row>}
 */
function indexRows(rows, key, label) {
  const indexed = new Map();
  for (const row of rows) {
    if (indexed.has(row[key])) throw new Error('Duplicate ' + label + ' in ranking paper');
    indexed.set(row[key], row);
  }
  return indexed;
}

/**
 * @param {{scopeId:string, publicationId:string, documentDigest:string}} paper
 * @param {Edition} edition
 */
function citesEdition(paper, edition) {
  return (
    paper.scopeId === edition.scopeId &&
    paper.publicationId === edition.publicationId &&
    paper.documentDigest === edition.issuedDocumentDigest
  );
}

/**
 * @param {Edition} edition
 * @param {ReadonlyMap<string, RankedEntry>} entries
 */
function readPaper(bytes, edition, entries) {
  const paper = validateRecord('FiledTeamStandings', parseWireJson(bytes));
  if (!citesEdition(paper, edition)) throw new Error('Team paper cites a different scope or issued document');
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

/**
 * Compare the filed values as printed, including the exact representation of a total.
 * @param {ReadonlyMap<string,RankedEntry>} beforeEntries
 * @param {ReadonlyMap<string,RankedEntry>} afterEntries
 */
function compareIndividuals(beforeEntries, afterEntries) {
  const individuals = [];
  const changedEntries = new Set();
  for (const entryId of new Set([...beforeEntries.keys(), ...afterEntries.keys()])) {
    const before = beforeEntries.get(entryId) ?? null;
    const after = afterEntries.get(entryId) ?? null;
    if (
      before?.resultRevisionId !== after?.resultRevisionId ||
      before?.rank !== after?.rank ||
      before?.reportedTotal !== after?.reportedTotal ||
      before?.sourceDigest !== after?.sourceDigest
    ) {
      individuals.push({ entryId, before, after });
      changedEntries.add(entryId);
    }
  }
  return { individuals, changedEntries };
}

/**
 * Both teams already have unique member IDs. Crediting order is immaterial.
 * @param {FiledTeam} before
 * @param {FiledTeam} after
 */
function sameTeam(before, after) {
  if (
    before.rank !== after.rank ||
    before.totalX10 !== after.totalX10 ||
    before.members.length !== after.members.length
  )
    return false;
  const credits = new Map();
  for (const member of before.members) credits.set(member.entryId, member.resultRevisionId);
  return after.members.every(({ entryId, resultRevisionId }) => credits.get(entryId) === resultRevisionId);
}

/**
 * Visit the original roster first so a change credited in both lists appears once at its original position.
 * @param {ReadonlyMap<string, FiledTeam>} beforeTeams
 * @param {ReadonlyMap<string, FiledTeam>} afterTeams
 * @param {ReadonlySet<string>} changedEntries
 */
function compareTeams(beforeTeams, afterTeams, changedEntries) {
  const teams = [];
  const incompleteTeams = [];
  for (const teamId of new Set([...beforeTeams.keys(), ...afterTeams.keys()])) {
    const before = beforeTeams.get(teamId) ?? null;
    const after = afterTeams.get(teamId) ?? null;
    const affected = new Set();
    let incomplete = false;
    for (const team of [before, after]) {
      if (!team) continue;
      if (team.rank === null || team.totalX10 === null || !team.members.length) incomplete = true;
      for (const { entryId } of team.members) if (changedEntries.has(entryId)) affected.add(entryId);
    }
    if (incomplete) incompleteTeams.push(teamId);
    if (affected.size || !before || !after || !sameTeam(before, after))
      teams.push({ teamId, before, after, affectedEntries: [...affected] });
  }
  return { teams, incompleteTeams };
}

/**
 * A selection cites the originally filed papers even if a later edition added entries or teams.
 * @param {import('@sasakiuri/saika-protocol/v3').FiledSelectionDependencies[]} selections
 * @param {Edition} edition
 * @param {ReadonlyMap<string, RankedEntry>} entries
 * @param {ReturnType<typeof readPaper>} original
 */
function checkSelections(selections, edition, entries, original) {
  for (const paper of selections) {
    if (!paper.entryIds.length && !paper.teamIds.length && !paper.parentSelectionIds.length)
      throw new Error('Selection paper contains no declared source');
    if (!citesEdition(paper, edition) || paper.teamPaperDigest !== original.digest)
      throw new Error('Selection dependency cites a different edition of the ranking papers');
    if (paper.entryIds.some((id) => !entries.has(id)) || paper.teamIds.some((id) => !original.teams.has(id)))
      throw new Error('Selection dependency is absent from the cited ranking papers');
  }
}

/**
 * @param {Standing} original
 * @param {Standing} latest
 * @param {Uint8Array[]} teamPapers
 * @param {import('@sasakiuri/saika-protocol/v3').FiledSelectionDependencies[]} [selections]
 */
export function compareRankingPapers(original, latest, teamPapers, selections) {
  const beforeEntries = indexRows(original.rows.values(), 'entryId', 'individual entry');
  const afterEntries = indexRows(latest.rows.values(), 'entryId', 'individual entry');
  const first = readPaper(teamPapers[0], original.assessment, beforeEntries);
  const last = readPaper(teamPapers[1], latest.assessment, afterEntries);
  const { individuals, changedEntries } = compareIndividuals(beforeEntries, afterEntries);
  const { teams, incompleteTeams } = compareTeams(first.teams, last.teams, changedEntries);
  if (selections) checkSelections(selections, original.assessment, beforeEntries, first);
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
