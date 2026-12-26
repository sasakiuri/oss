// SPDX-License-Identifier: Apache-2.0
import type { Participant } from '@/main/modules/championship';
import type { TeamResultDto } from '@/shared/ipc/contracts';
import type { FiledTeamComposition, FiledTeamEntry, TeamCompositionMember } from './TeamResultPorts';

interface TeamRoster {
  members: TeamCompositionMember[];
  composition: TeamResultDto['composition'];
}

export function teamEntryDetailsDiffer(left: TeamCompositionMember, right: TeamCompositionMember) {
  return (
    left.teamName !== right.teamName ||
    left.nationCode !== right.nationCode ||
    left.gender !== right.gender ||
    left.entryStatus !== right.entryStatus
  );
}

export function teamResultRosters(
  participants: readonly Participant[],
  versions: readonly FiledTeamComposition[],
  filedEntries: ReadonlyMap<string, FiledTeamEntry>,
): Map<string, TeamRoster> {
  const people = new Map(participants.map((p) => [p.id.value, p]));
  const current = new Map<string, TeamCompositionMember[]>();
  for (const p of participants) {
    if (!p.officialEntry.teamId) continue;
    const members = current.get(p.officialEntry.teamId) ?? [];
    members.push({ participantId: p.id.value, playerName: p.playerName, familyName: p.familyName, ...p.officialEntry });
    current.set(p.officialEntry.teamId, members);
  }

  const rosters = new Map<string, TeamRoster>();
  const nominated = new Set<string>();
  for (const { teamId, members, ...version } of versions) {
    const live = current.get(teamId) ?? [];
    const rosterChanges: NonNullable<TeamResultDto['composition']>['rosterChanges'] = [];
    const byId = new Map(live.map((member) => [member.participantId, member]));
    const recordedIds = new Set(members.map((member) => member.participantId));
    for (const member of members) {
      const { participantId, playerName } = member;
      nominated.add(participantId);
      const now = byId.get(participantId);
      if (!now) rosterChanges.push({ participantId, playerName, change: 'REMOVED' });
      else if (teamEntryDetailsDiffer(member, now))
        rosterChanges.push({ participantId, playerName, change: 'DETAILS_CHANGED' });
    }
    for (const { participantId, playerName } of live) {
      if (!recordedIds.has(participantId)) rosterChanges.push({ participantId, playerName, change: 'ADDED' });
    }
    const displayed = members.map((member) => {
      const person = people.get(member.participantId);
      return person ? { ...member, playerName: person.playerName, familyName: person.familyName } : member;
    });
    rosters.set(teamId, { members: displayed, composition: { ...version, rosterChanges } });
  }

  for (const [teamId, entries] of current) {
    if (rosters.has(teamId)) continue;
    const members = entries.filter(
      (member) => !nominated.has(member.participantId) && !filedEntries.has(member.participantId),
    );
    if (members.length) rosters.set(teamId, { members, composition: null });
  }
  return rosters;
}
