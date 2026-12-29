import type { RulePack } from './RulePack';
import { sha256Hex } from './sha256';

export interface RulePackIdentity {
  readonly id: string;
  readonly schemaVersion: RulePack['schemaVersion'];
  readonly fingerprint: {
    readonly algorithm: 'SHA-256';
    readonly value: string;
  };
}

/**
 * Creates the transport- and persistence-neutral identity of an exact Rule Pack.
 * The digest covers the complete definition, not only its human-readable ID.
 */
export function identifyRulePack(pack: RulePack): RulePackIdentity {
  return {
    id: pack.id,
    schemaVersion: pack.schemaVersion,
    fingerprint: {
      algorithm: 'SHA-256',
      value: sha256Hex(canonicalJson(pack)),
    },
  };
}

/** True when both identities name the same exact Rule Pack: ID, schema version and fingerprint. */
export function sameRulePackIdentity(left: RulePackIdentity, right: RulePackIdentity): boolean {
  return (
    left.id === right.id &&
    left.schemaVersion === right.schemaVersion &&
    left.fingerprint.algorithm === right.fingerprint.algorithm &&
    left.fingerprint.value === right.fingerprint.value
  );
}

/**
 * Stable JSON used when two applications compare an exact rule definition.
 * Keys are ordered by UTF-16 code units so the result does not depend on the process locale.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    entries.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
    const ordered: Record<string, unknown> = {};
    for (const [key, child] of entries) {
      if (child === undefined) continue;
      const data = canonicalize(child);
      if (key in ordered) {
        // Treat inherited names as data, even when the prototype defines a setter such as __proto__.
        const property = { __proto__: null, value: data, enumerable: true, writable: true, configurable: true };
        Object.defineProperty(ordered, key, property);
      } else {
        ordered[key] = data;
      }
    }
    return ordered;
  }
  return value;
}
