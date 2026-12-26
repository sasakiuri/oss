// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { readBoundedUtf8File } from '@/renderer/presentation/utils/readBoundedUtf8File';

/** A file whose arrayBuffer() returns `bytes`; jsdom's File has no arrayBuffer(). */
function fileOf(bytes: Uint8Array): File {
  const file = new File([bytes], 'input.json');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
  return file;
}

describe('readBoundedUtf8File', () => {
  it('reads UTF-8 text and keeps a byte order mark', async () => {
    const bytes = new TextEncoder().encode('﻿[{"name":"Grün"}]');
    await expect(readBoundedUtf8File(fileOf(bytes), bytes.length, 'too large')).resolves.toBe('﻿[{"name":"Grün"}]');
  });

  it('rejects a file above the limit with the given message', async () => {
    const bytes = new TextEncoder().encode('12345');
    await expect(readBoundedUtf8File(fileOf(bytes), 4, 'The file exceeds 4 bytes.')).rejects.toThrow(
      'The file exceeds 4 bytes.',
    );
  });

  it('rejects invalid UTF-8', async () => {
    await expect(readBoundedUtf8File(fileOf(new Uint8Array([0xff, 0xfe, 0x41])), 10, 'too large')).rejects.toThrow();
  });
});
