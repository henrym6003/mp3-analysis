import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import {
  BOUNDARY,
  multipartBody,
  multipartHeaders,
} from './helpers/multipart.js';

/** v1 (temp file) and the current streaming implementation must behave identically. */
describe.each(['/file-upload', '/file-upload-v1'])('POST %s', (url) => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ maxUploadMb: 2 });
  });
  afterAll(() => app.close());

  it('returns the frame count as JSON for the sample file', async () => {
    const sample = await readFile('fixtures/sample.mp3');
    const response = await app.inject({
      method: 'POST',
      url,
      headers: multipartHeaders,
      payload: multipartBody(sample, 'sample.mp3'),
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.json()).toEqual({ frameCount: 6089 });
  });

  it('returns 400 when the file is not an MP3', async () => {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: multipartHeaders,
      payload: multipartBody(Buffer.from('hello world'), 'notes.txt'),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: 'No MPEG-1 Layer III frames found in file',
      code: 'NOT_MP3',
    });
  });

  it('returns 400 when no file is attached', async () => {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: multipartHeaders,
      payload: `--${BOUNDARY}--\r\n`,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: 'No file uploaded',
      code: 'NO_FILE',
    });
  });

  it('returns 415 when the request is not multipart', async () => {
    const response = await app.inject({
      method: 'POST',
      url,
      payload: { hello: 'world' },
    });

    expect(response.statusCode).toBe(415);
    expect(response.json()).toHaveProperty('error');
  });

  it.each(['application/x-www-form-urlencoded', 'text/plain', 'audio/mpeg'])(
    'returns 415 for a raw %s body (not multipart)',
    async (contentType) => {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: { 'content-type': contentType },
        payload: Buffer.from('raw bytes'),
      });

      expect(response.statusCode).toBe(415);
      expect(response.json()).toEqual({
        error: 'Request must be multipart/form-data with a file field',
        code: 'UNSUPPORTED_MEDIA_TYPE',
      });
    },
  );

  it('returns 413 when the file exceeds the upload limit', async () => {
    const response = await app.inject({
      method: 'POST',
      url,
      headers: multipartHeaders,
      payload: multipartBody(Buffer.alloc(3 * 1024 * 1024), 'big.mp3'),
    });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({
      error: 'File is too large',
      code: 'FILE_TOO_LARGE',
    });
  });
});
