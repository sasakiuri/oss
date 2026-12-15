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

/**
 * Append-only link from a procedure case to a competition or event scope, which keeps the case independent of the
 * competition and event modules.
 */
export class CaseScopeLink {
  private constructor(
    readonly id: string,
    readonly caseId: string,
    readonly scopeType: CaseScopeType,
    readonly scopeId: string,
    readonly linkedBy: string,
    readonly note: string | null,
    readonly linkedAt: Date,
  ) {
    Object.freeze(this);
  }

  static create(props: CreateCaseScopeLinkProps): CaseScopeLink {
    assertScopeType(props.scopeType);
    const linkedAt = validDate(props.linkedAt ?? new Date(), 'linkedAt');
    return new CaseScopeLink(
      crypto.randomUUID(),
      requiredText(props.caseId, 'caseId'),
      props.scopeType,
      requiredText(props.scopeId, 'scopeId'),
      requiredText(props.linkedBy, 'linkedBy'),
      optionalText(props.note),
      linkedAt,
    );
  }

  static reconstruct(props: {
    id: string;
    caseId: string;
    scopeType: CaseScopeType;
    scopeId: string;
    linkedBy: string;
    note: string | null;
    linkedAt: Date;
  }): CaseScopeLink {
    assertScopeType(props.scopeType);
    return new CaseScopeLink(
      props.id,
      props.caseId,
      props.scopeType,
      props.scopeId,
      props.linkedBy,
      props.note,
      validDate(props.linkedAt, 'linkedAt'),
    );
  }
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
