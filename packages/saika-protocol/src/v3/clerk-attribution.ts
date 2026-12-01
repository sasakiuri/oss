// SPDX-License-Identifier: MIT

/** Project the account used by legacy clerks without treating an account UUID as a verified person. */
export function readClerkAttribution(value: unknown, role: 'enteredBy' | 'recordedBy'): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const account = role + 'PrincipalId';
  const person = role + 'PersonId';
  if (Object.hasOwn(value, account) || !Object.hasOwn(value, person)) return value;
  const record = value as Record<string, unknown>;
  return { ...record, [account]: record[person], [person]: null };
}
