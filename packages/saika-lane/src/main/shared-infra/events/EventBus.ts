// SPDX-License-Identifier: Apache-2.0
/** Modules extend EventRegistry through declaration merging to type their events. */

/** Event registry - extended via declare module */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface EventRegistry {}

/** Base event shape — saika.lane requires aggregateId for ID capture */
export interface DomainEvent {
  readonly type: string;
  readonly timestamp: number;
  readonly aggregateId: string;
}

/** A registry entry must be a domain event whose type matches its subscription name. */
type CheckedRegistry<T extends { [Name in keyof T]: DomainEvent & { readonly type: Name } }> = T;
export type EventMap = CheckedRegistry<EventRegistry>;
export type EventName = keyof EventMap & string;
export type AnyDomainEvent = EventMap[EventName];
