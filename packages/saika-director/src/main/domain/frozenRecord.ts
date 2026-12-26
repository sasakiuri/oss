// SPDX-License-Identifier: Apache-2.0

/**
 * The base class of an immutable record entity: an instance holds exactly the named fields it is constructed with and
 * is frozen. Each field is declared once, in the fields type; `create` validates into that object and `reconstruct`
 * passes the stored one, so no argument can land in a neighbouring field of the same type.
 */
export function frozenRecord<Fields extends object>(): new (fields: Fields) => Readonly<Fields> {
  return class {
    constructor(fields: Fields) {
      Object.assign(this, fields);
      Object.freeze(this);
    }
  } as new (fields: Fields) => Readonly<Fields>;
}
