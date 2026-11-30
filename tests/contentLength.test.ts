import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { multipartBody, multipartHeaders } from './helpers/multipart.js';

const MAX_BYTES = 1024 * 1024;

const headers = multipartHeaders;

/** The early Content-Length checks only apply to /file-upload (v1 is frozen). */
describe('POST /file-upload Content-Length handling', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ maxUploadMb: MAX_BYTES / (1024 * 1024) });
  });
  afterAll(() => app.close());

  it('returns 411 when Content-Length is missing (streamed body)', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/file-upload',
      headers: { ...headers, 'transfer-encoding': 'chunked' },
      payload: Readable.from([multipartBody(Buffer.alloc(100))]),
    });

    expect(response.statusCode).toBe(411);
    expect(response.json()).toEqual({
      error: 'Content-Length header is required',
      code: 'LENGTH_REQUIRED',
    });
    expect(response.headers.connection).toBe('close');
  });

  it.each(['-5', '1.5', 'abc'])(
    'returns 400 for an invalid Content-Length (%s)',
    async (value) => {
      const response = await app.inject({
        method: 'POST',
        url: '/file-upload',
        headers: { ...headers, 'content-length': value },
        payload: multipartBody(Buffer.alloc(100)),
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'Invalid Content-Length header',
        code: 'INVALID_CONTENT_LENGTH',
      });
    },
  );

  it('returns 413 straight away when Content-Length is over the limit', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/file-upload',
      headers,
      payload: multipartBody(Buffer.alloc(MAX_BYTES + 100 * 1024)),
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({
      error: 'File is too large',
      code: 'FILE_TOO_LARGE',
    });
    expect(response.headers.connection).toBe('close');
  });

  it('does not reject a file just under the limit because of multipart overhead', async () => {
    // Body (file + boundaries) is slightly over MAX_BYTES, but the file is not.
    const response = await app.inject({
      method: 'POST',
      url: '/file-upload',
      headers,
      payload: multipartBody(Buffer.alloc(MAX_BYTES - 10)),
    });

    // Passed both size checks; it's rejected only because it isn't an MP3.
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: 'No MPEG-1 Layer III frames found in file',
      code: 'NOT_MP3',
    });
  });

  it('falls back to the streaming cutoff when the file is a little over the limit', async () => {
    // Content-Length is within the overhead allowance, so the early check passes,
    // but the file itself is over the limit and is cut off while streaming.
    const response = await app.inject({
      method: 'POST',
      url: '/file-upload',
      headers,
      payload: multipartBody(Buffer.alloc(MAX_BYTES + 1000)),
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({
      error: 'File is too large',
      code: 'FILE_TOO_LARGE',
    });
  });
});
