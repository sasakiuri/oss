// SPDX-License-Identifier: MIT

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const wireByteLimit = 256 * 1024;
const maxDepth = 32;
const maxProperties = 1024;
const maxElements = 100_000;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

class WireJsonParser {
  private offset = 0;
  private readonly whitespace = /[ \t\r\n]*/y;
  private readonly literalPrefix = /[^"\\]*/y;
  private readonly simpleKey = /"([\w.:-]+)"/y;
  private readonly scalar = /true|false|null|-?(?:0|[1-9]\d*)/y;

  private readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  parse(): JsonValue {
    const value = this.readValue(0);
    this.skipWhitespace();
    if (this.offset !== this.source.length) throw new SyntaxError('Unexpected trailing JSON data');
    return value;
  }

  private skipWhitespace(): void {
    if (this.source.charCodeAt(this.offset) > 0x20) return;
    this.whitespace.lastIndex = this.offset;
    this.whitespace.test(this.source);
    this.offset = this.whitespace.lastIndex;
  }

  private consume(token: string): boolean {
    this.skipWhitespace();
    if (this.source[this.offset] !== token) return false;
    this.offset++;
    return true;
  }

  private readValue(depth: number): JsonValue {
    if (depth > maxDepth) throw new RangeError('Wire JSON nesting exceeds the depth limit');
    this.skipWhitespace();
    switch (this.source[this.offset]) {
      case '{':
        return this.readObject(depth);
      case '[':
        return this.readArray(depth);
      case '"':
        return this.readString();
      default:
        return this.readScalar();
    }
  }

  private readObject(depth: number): JsonValue {
    this.offset++;
    const entries = new Map<string, JsonValue>();
    if (this.consume('}')) return {};
    do {
      if (entries.size === maxProperties) throw new RangeError('Too many wire JSON properties');
      this.skipWhitespace();
      const key = this.readKey();
      if (entries.has(key)) throw new SyntaxError('Duplicate wire JSON key');
      if (!this.consume(':')) throw new SyntaxError('Expected a colon after the JSON key');
      entries.set(key, this.readValue(depth + 1));
    } while (this.consume(','));
    if (!this.consume('}')) throw new SyntaxError('Expected the end of a JSON object');
    return Object.fromEntries(entries);
  }

  private readArray(depth: number): JsonValue[] {
    this.offset++;
    const elements: JsonValue[] = [];
    if (this.consume(']')) return elements;
    do {
      if (elements.length === maxElements) throw new RangeError('Too many wire JSON array elements');
      elements.push(this.readValue(depth + 1));
    } while (this.consume(','));
    if (!this.consume(']')) throw new SyntaxError('Expected the end of a JSON array');
    return elements;
  }

  private readKey(): string {
    // Common field names need no unescaping. Compare all keys after decoding,
    // so a literal and its escaped spelling still count as a duplicate.
    this.simpleKey.lastIndex = this.offset;
    const match = this.simpleKey.exec(this.source);
    if (match) {
      this.offset = this.simpleKey.lastIndex;
      return match[1]!;
    }
    const key = this.readString();
    if (/\P{ASCII}/u.test(key)) throw new SyntaxError('Wire JSON keys must be ASCII');
    return key;
  }

  private readString(): string {
    const start = this.offset;
    if (this.source[this.offset++] !== '"') throw new SyntaxError('Expected a JSON string');
    // Skip the literal prefix in one pass. JSON.parse still validates controls and
    // avoids retaining the entire message through a short substring.
    this.literalPrefix.lastIndex = this.offset;
    this.literalPrefix.test(this.source);
    this.offset = this.literalPrefix.lastIndex;
    let escaped = false;
    while (this.offset < this.source.length) {
      const character = this.source[this.offset++];
      if (character === '\\') {
        escaped = true;
        this.offset++;
      } else if (character === '"') {
        const value: string = JSON.parse(this.source.slice(start, this.offset));
        // The fatal UTF-8 decoder rules out literal unpaired surrogates. Escapes can still produce them.
        // In Unicode mode a valid pair matches one supplementary code point.
        if (escaped && /[\uD800-\uDFFF]/u.test(value)) throw new SyntaxError('Unpaired surrogate in wire JSON');
        return value;
      }
    }
    throw new SyntaxError('Unterminated JSON string');
  }

  private readScalar(): boolean | number | null {
    this.scalar.lastIndex = this.offset;
    const match = this.scalar.exec(this.source);
    if (!match) throw new SyntaxError('Expected a wire JSON value');
    this.offset = this.scalar.lastIndex;
    switch (match[0]) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'null':
        return null;
      default: {
        const integer = Number(match[0]);
        if (!Number.isSafeInteger(integer)) throw new RangeError('Wire JSON integer exceeds the safe range');
        return integer === 0 ? 0 : integer;
      }
    }
  }
}

/** Read original wire bytes before number conversion or duplicate key loss. */
export function parseWireJson(bytes: Uint8Array, maxBytes = wireByteLimit): JsonValue {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || maxBytes > wireByteLimit) {
    throw new RangeError('Invalid wire JSON byte limit');
  }
  if (bytes.byteLength > maxBytes) throw new RangeError('Wire JSON exceeds the byte limit');
  return new WireJsonParser(utf8.decode(bytes)).parse();
}

function serialize(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(serialize).join(',')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  // JSON.stringify(object) would reorder integer-like keys even on a presorted object.
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${serialize(value[key]!)}`).join(',')}}`;
}

/** Produce UTF-8 JCS bytes for the restricted wire profile, preserving array order and Unicode text. */
export function canonicalizeWireJson(bytes: Uint8Array, maxBytes = wireByteLimit): Uint8Array {
  return encoder.encode(serialize(parseWireJson(bytes, maxBytes)));
}

/** Canonical wire bytes of a value as `JSON.stringify` serializes it, under the same limits as received wire JSON. */
export function canonicalWireValue(value: unknown, maxBytes = wireByteLimit): Uint8Array {
  return canonicalizeWireJson(encoder.encode(JSON.stringify(value)), maxBytes);
}
