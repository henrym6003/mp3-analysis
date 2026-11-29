import { readFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

const BOUNDARY = '----test-boundary';

function multipartBody(content: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="a.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

describe.each(['/file-upload', '/file-upload-v1'])(
  'request log for %s',
  (url) => {
    it('includes frameCount, file size and max upload in the res object of "request completed"', async () => {
      const lines: Record<string, unknown>[] = [];
      const app = await buildApp({
        logger: true,
        logStream: new Writable({
          write(chunk, _encoding, done) {
            lines.push(JSON.parse(String(chunk)));
            done();
          },
        }),
      });

      const response = await app.inject({
        method: 'POST',
        url,
        headers: {
          'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
        },
        payload: multipartBody(await readFile('fixtures/sample.mp3')),
      });
      await app.close();

      expect(response.statusCode).toBe(200);
      const completed = lines.find((l) => l.msg === 'request completed');
      expect(completed?.res).toEqual({
        statusCode: 200,
        frameCount: 6089,
        fileSizeMb: 1.39, // 1458172 bytes
        maxUploadMb: 200,
      });
    });

    it('omits frameCount when there is no result (error responses)', async () => {
      const lines: Record<string, unknown>[] = [];
      const app = await buildApp({
        logger: true,
        logStream: new Writable({
          write(chunk, _encoding, done) {
            lines.push(JSON.parse(String(chunk)));
            done();
          },
        }),
      });

      await app.inject({
        method: 'POST',
        url,
        headers: {
          'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
        },
        payload: multipartBody(Buffer.from('not an mp3')),
      });
      await app.close();

      const completed = lines.find((l) => l.msg === 'request completed');
      expect(completed?.res).toEqual({
        statusCode: 400,
        fileSizeMb: 0, // 10 bytes rounds to 0 at 2 decimals
        maxUploadMb: 200,
      });
    });
  },
);
