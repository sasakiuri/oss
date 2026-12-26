// SPDX-License-Identifier: Apache-2.0

/** One entry type of a procedure: the statuses it may follow and the status it leaves the case in. */
export interface LifecycleTransition<Status extends string> {
  /** The statuses the entry may follow; `ANY` allows every status. */
  readonly from: readonly Status[] | 'ANY';
  /** The status after the entry; `null` keeps the current one. */
  readonly to: Status | null;
  /** The error when the case is in a status the entry may not follow. */
  readonly refusal?: string;
}

/** A procedure lifecycle: one transition per entry type, in the order the entry types are offered. */
export type Lifecycle<EntryType extends string, Status extends string> = {
  readonly [Type in EntryType]: LifecycleTransition<Status>;
};

/** The status the entries, in recorded order, leave a case in. */
export function lifecycleStatus<EntryType extends string, Status extends string>(
  lifecycle: Lifecycle<EntryType, Status>,
  initial: Status,
  entries: readonly { readonly type: EntryType }[],
): Status {
  let status = initial;
  for (const entry of entries) status = lifecycle[entry.type].to ?? status;
  return status;
}

/** Whether an entry of the type may follow the status. */
export function lifecycleAllows<EntryType extends string, Status extends string>(
  lifecycle: Lifecycle<EntryType, Status>,
  status: Status,
  next: EntryType,
): boolean {
  const { from } = lifecycle[next];
  return from === 'ANY' || from.includes(status);
}

/** The entry types that may follow the status, in the lifecycle's order. */
export function lifecycleEntryTypes<EntryType extends string, Status extends string>(
  lifecycle: Lifecycle<EntryType, Status>,
  status: Status,
): EntryType[] {
  return (Object.keys(lifecycle) as EntryType[]).filter((type) => lifecycleAllows(lifecycle, status, type));
}
