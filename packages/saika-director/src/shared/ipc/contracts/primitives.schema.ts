// SPDX-License-Identifier: Apache-2.0
/** Primitive values the IPC contracts share. Each keeps the exact meaning of the copies it replaced. */
import { z } from 'zod';

/** A UUID as `z.string().uuid()` accepts it. Wire records use the stricter `wireId`. */
export const uuidSchema = z.string().uuid();

/** A SHA-256 digest as 64 lower-case hexadecimal digits. */
export const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** A SHA-256 digest as `sha256:` and 64 lower-case hexadecimal digits, the v3 wire form. */
export const sha256DigestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
