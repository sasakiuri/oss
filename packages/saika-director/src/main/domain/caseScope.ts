import { frozenRecord } from './frozenRecord';
import { CASE_SCOPE_TYPES } from '@/shared/ipc/contracts/caseScope.schema';

import { optionalText, requiredText, validDate } from './guards';

export type CaseScopeType = (typeof CASE_SCOPE_TYPES)[number];

interface CreateCaseScopeLinkProps {
  caseId: string;
  scopeType: CaseScopeType;
  scopeId: string;
  linkedBy: string;
  note?: string;
  linkedAt?: Date;
}

interface CaseScopeLinkFields {
  id: string;
  caseId: string;
  scopeType: CaseScopeType;
  scopeId: string;
  linkedBy: string;
  note: string | null;
  linkedAt: Date;
}

/**
 * Append-only link from a procedure case to a competition or event scope, which keeps the case independent of the
 * competition and event modules.
 */
export class CaseScopeLink extends frozenRecord<CaseScopeLinkFields>() {
  private constructor(fields: CaseScopeLinkFields) {
    super(fields);
  }

  static create(props: CreateCaseScopeLinkProps): CaseScopeLink {
    assertScopeType(props.scopeType);
    const linkedAt = validDate(props.linkedAt ?? new Date(), 'linkedAt');
    return new CaseScopeLink({
      id: crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      scopeType: props.scopeType,
      scopeId: requiredText(props.scopeId, 'scopeId'),
      linkedBy: requiredText(props.linkedBy, 'linkedBy'),
      note: optionalText(props.note),
      linkedAt,
    });
  }

  static reconstruct(props: CaseScopeLinkFields): CaseScopeLink {
    assertScopeType(props.scopeType);
    return new CaseScopeLink({
      id: props.id,
      caseId: props.caseId,
      scopeType: props.scopeType,
      scopeId: props.scopeId,
      linkedBy: props.linkedBy,
      note: props.note,
      linkedAt: validDate(props.linkedAt, 'linkedAt'),
    });
  }
}

export function serializeCaseScopeLink(scope: CaseScopeLink) {
  return {
    id: scope.id,
    caseId: scope.caseId,
    scopeType: scope.scopeType,
    scopeId: scope.scopeId,
    linkedBy: scope.linkedBy,
    note: scope.note,
    linkedAt: scope.linkedAt.toISOString(),
  };
}

/** Throws `message` when two of the scopes name the same scope. */
export function assertUniqueCaseScopes(
  scopes: readonly { readonly scopeType: CaseScopeType; readonly scopeId: string }[],
  message: string,
): void {
  const keys = scopes.map((scope) => `${scope.scopeType}:${scope.scopeId}`);
  if (new Set(keys).size !== keys.length) throw new Error(message);
}

function assertScopeType(value: CaseScopeType): void {
  if (!CASE_SCOPE_TYPES.includes(value)) throw new Error('scopeType is invalid');
}
