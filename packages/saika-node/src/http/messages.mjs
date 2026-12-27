// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { ApiError } from '../wire.mjs';

/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */

const uploadChunkLimit = 1024 * 1024;

/**
 * Keep the socket available for a problem response when the stream exceeds the limit.
 * @param {Request} req
 * @param {string} type
 * @param {number} limit
 */
export async function readBody(req, type, limit) {
  if (req.headers['content-type']?.split(';')[0]?.toLowerCase() !== type || req.headers['content-encoding'])
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE');
  if (Number(req.headers['content-length']) > limit) throw new ApiError(413, 'TOO_LARGE');
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > limit) throw new ApiError(413, 'TOO_LARGE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

/**
 * An upload declares an inclusive byte range. Check the range before the media type,
 * then check its length against the bytes actually received.
 * @param {Request} req
 */
export async function readUploadChunk(req) {
  const match = /^bytes (\d{1,16})-(\d{1,16})\/(\d{1,16})$/.exec(req.headers['content-range'] ?? '');
  if (!match) throw new ApiError(400, 'INVALID_CONTENT_RANGE');
  const [start, end, total] = match.slice(1).map(Number);
  if (
    ![start, end, total].every(Number.isSafeInteger) ||
    start > end ||
    end >= total ||
    end - start + 1 > uploadChunkLimit
  )
    throw new ApiError(400, 'INVALID_CONTENT_RANGE');
  const bytes = await readBody(req, 'application/octet-stream', uploadChunkLimit);
  if (bytes.length !== end - start + 1) throw new ApiError(400, 'INVALID_CONTENT_RANGE');
  return { start, total, bytes };
}

/**
 * @param {Response} res
 * @param {number} status
 * @param {unknown} value
 */
export function json(res, status, value, cacheControl = 'no-store') {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': cacheControl,
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(value));
}

/**
 * @param {Response} res
 * @param {{size: number, chunks: Iterable<Uint8Array>}} file
 */
export async function sendFile(res, file) {
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': file.size,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  await pipeline(Readable.from(file.chunks), res);
}

/**
 * @param {Response} res
 * @param {Uint8Array} bytes
 */
export function sendBytes(res, bytes) {
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': bytes.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return res.end(bytes);
}
