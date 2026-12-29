// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { canonicalizeWireJson, canonicalWireValue, parseWireJson } from '../src/v3/json';

const encode = (text: string) => new TextEncoder().encode(text);
const canonical = (text: string) => new TextDecoder().decode(canonicalizeWireJson(encode(text)));

describe('v3 wire JSON', () => {
  it('sorts decoded ASCII keys lexically at each level and preserves array order', () => {
    const input = ' \t{ "a": [true, false, null, { "z": 0, "1": 1, "00": 2 }], "2":2, "\\u0031\\u0030":10 }\r\n';
    const expected = '{"10":10,"2":2,"a":[true,false,null,{"00":2,"1":1,"z":0}]}';
    expect(canonical(input)).toBe(expected);
    expect(canonical(expected)).toBe(expected);
  });

  it('decodes valid surrogate pairs and preserves decomposed and composed text', () => {
    const input = String.raw`["\uD83D\uDE00","\u00e9","e\u0301","\/\b\f\n\r\t","\"\\","\u0001"]`;
    expect(canonical(input)).toBe(JSON.stringify(['\u{1F600}', '\u00e9', 'e\u0301', '/\b\f\n\r\t', '"\\', '\u0001']));
  });

  it('preserves literal Unicode and switches to JSON decoding at the first escape', () => {
    const text = 'abc \u{1f600}\u2028\u2029\u0085';
    const input = JSON.stringify(['', text, text + '"', text + '\\end', text + '\u0000']);
    expect(parseWireJson(encode(input))).toEqual(['', text, text + '"', text + '\\end', text + '\u0000']);
    expect(canonical(input)).toBe(input);
    expect(() => parseWireJson(encode('{"name":"ok","na\\u006de":"duplicate"}'))).toThrow('Duplicate wire JSON key');
  });

  it('rejects each unescaped JSON control character even after a long literal prefix', () => {
    const prefix = 'literal'.repeat(1000);
    for (let code = 0; code < 32; code++) {
      const text = prefix + String.fromCharCode(code);
      expect(() => parseWireJson(encode('"' + text + '"'))).toThrow(SyntaxError);
      expect(parseWireJson(encode(JSON.stringify(text)))).toBe(text);
    }
  });

  it('decodes mixed key spellings before checking duplicates at the current depth', () => {
    const plain = 'field_1.a:b-c';
    const escaped = 'field_1.a\\u003ab-c';
    for (const [first, second] of [
      [plain, escaped],
      [escaped, plain],
    ]) {
      expect(() => parseWireJson(encode('{"' + first + '":0,"' + second + '":1}'))).toThrow('Duplicate wire JSON key');
    }
    expect(parseWireJson(encode('{"field_1.a:b-c":{"field_1.a\\u003ab-c":1},"":true,"two words":null}'))).toEqual({
      [plain]: { [plain]: 1 },
      '': true,
      'two words': null,
    });
    expect(() => parseWireJson(encode('{"field_1.a:b-cé":0}'))).toThrow('Wire JSON keys must be ASCII');
    expect(() => parseWireJson(encode('{"field_1.a:b-c\n":0}'))).toThrow(SyntaxError);
  });

  it('keeps ordinary JSON semantics for keys with prototype names', () => {
    const value = parseWireJson(encode('{"__proto__":{"constructor":1},"toString":false}'));
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.hasOwn(value as object, '__proto__')).toBe(true);
    expect(canonical('{"toString":false,"__proto__":{"constructor":1}}')).toBe(
      '{"__proto__":{"constructor":1},"toString":false}',
    );
  });

  it('accepts both safe boundaries and serializes signed zero as zero', () => {
    expect(canonical('[9007199254740991,-9007199254740991,-0]')).toBe('[9007199254740991,-9007199254740991,0]');
  });

  it.each([
    '',
    'true false',
    'null\u00a0',
    '+1',
    '01',
    '1e0',
    '-1.0',
    '9007199254740990.9',
    '9007199254740992',
    '-9007199254740993',
    'NaN',
    'Infinity',
    '{"outer":{"a":1,"\\u0061":2}}',
    '{"__proto__":1,"__proto__":1}',
    '{"\\u00e9":1}',
    '{"a":0,}',
    '{"a" 0}',
    '{[]:0}',
    '[1,]',
    '[0 1]',
    '[true',
    '"\\uD800"',
    '"x\\uDC00"',
    '"\\q"',
    '"unterminated',
    '"raw\nnewline"',
  ])('rejects disallowed wire JSON %j', (source) => {
    expect(() => parseWireJson(encode(source))).toThrow();
  });

  it.each([
    Uint8Array.of(0x22, 0xc0, 0xaf, 0x22),
    Uint8Array.of(0x22, 0xed, 0xa0, 0x80, 0x22),
    Uint8Array.of(0xef, 0xbb, 0xbf, 0x31),
  ])('rejects malformed UTF-8 and a leading BOM', (bytes) => {
    expect(() => canonicalizeWireJson(bytes)).toThrow();
  });

  it('charges the original bytes before decoding, including whitespace and multibyte sequences', () => {
    const bytes = encode('"\u00e9" ');
    expect(parseWireJson(bytes, 5)).toBe('\u00e9');
    expect(() => canonicalizeWireJson(bytes, 4)).toThrow(RangeError);
    const limit = 256 * 1024;
    expect(parseWireJson(encode('0'.padStart(limit)))).toBe(0);
    expect(() => parseWireJson(encode('0'.padStart(limit + 1)))).toThrow(RangeError);
    for (const invalidLimit of [-1, 0.5, Infinity, NaN, limit + 1]) {
      expect(() => parseWireJson(bytes, invalidLimit)).toThrow(RangeError);
    }
  });

  it('enforces the depth limit before descending into a nested value', () => {
    const nested = (count: number) => '{"a":['.repeat(count) + 'null' + ']}'.repeat(count);
    expect(canonical(nested(16))).toBe(nested(16));
    expect(() => parseWireJson(encode('[' + nested(16) + ']'))).toThrow(RangeError);
  });

  it('enforces the property and array element limits per container', () => {
    const properties = Array.from({ length: 1024 }, (_, index) => JSON.stringify(String(index)) + ':0').join(',');
    const elements = Array<string>(100_000).fill('0').join(',');
    expect(Object.keys(parseWireJson(encode('{' + properties + '}')) as object)).toHaveLength(1024);
    expect(() => parseWireJson(encode('{"extra":1,' + properties + '}'))).toThrow(RangeError);
    expect(parseWireJson(encode('[' + elements + ']'))).toHaveLength(100_000);
    expect(() => parseWireJson(encode('[1,' + elements + ']'))).toThrow(RangeError);
  });

  it('canonicalizes a value as JSON.stringify serializes it, with the wire reader limits', () => {
    const value = { z: [1, undefined, 'e\u0301'], a: { skipped: undefined, at: new Date(0) }, '10': -0 };
    expect(new TextDecoder().decode(canonicalWireValue(value))).toBe(
      '{"10":0,"a":{"at":"1970-01-01T00:00:00.000Z"},"z":[1,null,"e\u0301"]}',
    );
    expect(canonicalWireValue(value)).toEqual(canonicalizeWireJson(encode(JSON.stringify(value))));
    expect(() => canonicalWireValue({ é: 1 })).toThrow(SyntaxError);
    expect(() => canonicalWireValue(2 ** 53)).toThrow(RangeError);
    expect(() => canonicalWireValue('x'.repeat(16), 17)).toThrow(RangeError);
  });
});
