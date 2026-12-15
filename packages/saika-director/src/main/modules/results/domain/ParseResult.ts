/** The outcome of parsing stored data: the value, or the reason it could not be read. */
export type ParseResult<T, E> =
  { readonly success: true; readonly data: T } | { readonly success: false; readonly error: E };

export const ParseResult = {
  ok<T>(data: T): { readonly success: true; readonly data: T } {
    return { success: true, data };
  },
  err<E>(error: E): { readonly success: false; readonly error: E } {
    return { success: false, error };
  },
} as const;

/** Why stored data could not be parsed. */
export interface ParseError {
  readonly code: string;
  readonly message: string;
  readonly context?: Record<string, unknown>;
}

export function createParseError(code: string, message: string, context?: Record<string, unknown>): ParseError {
  return { code, message, context };
}
