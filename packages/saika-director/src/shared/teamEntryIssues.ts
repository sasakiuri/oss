// SPDX-License-Identifier: Apache-2.0
interface TeamEntry {
  gender: string;
  entryStatus: string;
  nationCode: string | null;
}

/** Composition checks shared by the registration desk and the official team projection. */
export function teamEntryIssues(members: readonly TeamEntry[], format: 'MIXED_PAIR' | 'THREE_MEMBER'): string[] {
  const issues: string[] = [];
  const expectedMembers = format === 'MIXED_PAIR' ? 2 : 3;
  if (members.length !== expectedMembers) {
    issues.push(`ISSF requires exactly ${expectedMembers} team members; found ${members.length}`);
  }
  if (members.some((member) => member.entryStatus !== 'COMPETING')) {
    issues.push('Only COMPETING entries are eligible for an official team result');
  }
  const genders = members.map((member) => member.gender);
  if (format === 'MIXED_PAIR') {
    if (!(genders.length === 2 && genders.includes('M') && genders.includes('F'))) {
      issues.push('A Mixed Team must contain one male and one female athlete');
    }
  } else if (new Set(genders).size !== 1 || genders[0] === 'UNSPECIFIED') {
    issues.push('A three-member Team must contain athletes of the same recorded gender');
  }
  const nations = new Set(members.map((member) => member.nationCode?.trim().toUpperCase() || null));
  if (nations.size !== 1 || nations.has(null)) {
    issues.push('All team members must have the same recorded nation code');
  }
  return issues;
}
