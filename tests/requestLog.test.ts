import { readFile } from 'node:fs/promises';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { frame } from './helpers/mp3Fixtures.js';
import { multipartBody, multipartHeaders } from './helpers/multipart.js';

// pino numeric levels
const INFO = 30;
const WARN = 40;
const ERROR = 50;

type LogLine = Record<string, unknown> & {
  level: number;
  msg: string;
  res?: Record<string, unknown>;
};

/** Builds an app that logs into an array instead of stdout. */
async function appWithLogs(
  options: Parameters<typeof buildApp>[0] = {},
): Promise<{ app: FastifyInstance; lines: LogLine[] }> {
  const lines: LogLine[] = [];
  const app = await buildApp({
    ...options,
    logger: true,
    logStream: new Writable({
      write(chunk, _encoding, done) {
        lines.push(JSON.parse(String(chunk)));
        done();
      },
    }),
  });
  return { app, lines };
}

const completedLine = (lines: LogLine[]) =>
  lines.find((l) => l.msg === 'request completed');
const failedLine = (lines: LogLine[]) =>
  lines.find((l) => l.msg === 'request failed');

async function upload(
  app: FastifyInstance,
  url: string,
  content: Buffer,
): Promise<number> {
  const response = await app.inject({
    method: 'POST',
    url,
    headers: multipartHeaders,
    payload: multipartBody(content),
  });
  await app.close();
  return response.statusCode;
}

describe.each(['/file-upload', '/file-upload-v1'])(
  'request log for %s',
  (url) => {
    it('includes frameCount, file size and max upload in the res object', async () => {
      const { app, lines } = await appWithLogs();
      const status = await upload(
        app,
        url,
        await readFile('fixtures/sample.mp3'),
      );

      expect(status).toBe(200);
      expect(lines.find((l) => l.msg === 'incoming request')).toBeDefined();
      const completed = completedLine(lines);
      expect(completed?.level).toBe(INFO);
      expect(completed?.res).toEqual({
        statusCode: 200,
        frameCount: 6089,
        fileSizeMb: 1.39, // 1458172 bytes
        maxUploadMb: 200,
      });
    });

    it('records errorCode (and no frameCount) for a file that is not an MP3', async () => {
      const { app, lines } = await appWithLogs();
      await upload(app, url, Buffer.from('not an mp3'));

      const completed = completedLine(lines);
      expect(completed?.level).toBe(INFO); // an expected client error
      expect(completed?.res).toMatchObject({
        statusCode: 400,
        errorCode: 'NOT_MP3',
        fileSizeMb: 0, // 10 bytes rounds to 0 at 2 decimals
        maxUploadMb: 200,
      });
      expect(completed?.res).not.toHaveProperty('frameCount');
      expect(failedLine(lines)).toBeUndefined(); // no stack-trace noise
    });
  },
);

/** File anomalies are reported by the streaming endpoint only (v1 is the frozen reference). */
describe('request log: file anomalies on /file-upload', () => {
  const sample = () => readFile('fixtures/sample.mp3');

  it('has no mp3 field and stays at info for a clean file', async () => {
    const { app, lines } = await appWithLogs();
    await upload(app, '/file-upload', await sample());

    const completed = completedLine(lines);
    expect(completed?.level).toBe(INFO);
    expect(completed?.res).not.toHaveProperty('mp3');
  });

  it('warns about a re-sync when part of the file is damaged', async () => {
    const damaged = Buffer.from(await sample());
    damaged.fill(0, 700_000, 700_400); // wipe 400 bytes in the middle

    const { app, lines } = await appWithLogs();
    expect(await upload(app, '/file-upload', damaged)).toBe(200);

    const completed = completedLine(lines);
    expect(completed?.level).toBe(WARN);
    expect(completed?.res).toMatchObject({
      statusCode: 200,
      mp3: { anomalies: ['RESYNC'], resyncCount: 1 },
    });
    expect(completed?.res?.frameCount).toBeLessThan(6089);
  });

  it('warns when the file ends part-way through a frame', async () => {
    const truncated = (await sample()).subarray(0, 700_000);

    const { app, lines } = await appWithLogs();
    expect(await upload(app, '/file-upload', truncated)).toBe(200);

    const completed = completedLine(lines);
    expect(completed?.level).toBe(WARN);
    expect(completed?.res).toMatchObject({
      mp3: { anomalies: ['TRUNCATED_FINAL_FRAME'] },
    });
  });

  it('only notes (info) benign trailing junk after the last frame', async () => {
    const withJunk = Buffer.concat([frame(), frame(), Buffer.alloc(300, 0x11)]);

    const { app, lines } = await appWithLogs();
    expect(await upload(app, '/file-upload', withJunk)).toBe(200);

    const completed = completedLine(lines);
    expect(completed?.level).toBe(INFO);
    expect(completed?.res).toMatchObject({
      mp3: { anomalies: ['TRAILING_JUNK'], trailingJunkBytes: 300 },
    });
  });

  it('explains a file rejected as not an MP3 (an ID3 tag that swallows the whole file)', async () => {
    const hugeId3 = Buffer.concat([
      Buffer.from('ID3\x03\x00\x00\x7f\x7f\x7f\x7f'), // tag claims ~256 MB
      frame(),
    ]);

    const { app, lines } = await appWithLogs();
    expect(await upload(app, '/file-upload', hugeId3)).toBe(400);

    const completed = completedLine(lines);
    expect(completed?.res).toMatchObject({
      errorCode: 'NOT_MP3',
      mp3: { id3v2Bytes: 10 + 0x0fffffff, anomalies: [] },
    });
  });

  it('logs how much arrived when a file streams past the limit', async () => {
    const { app, lines } = await appWithLogs({ maxUploadMb: 1 });
    const status = await upload(
      app,
      '/file-upload',
      Buffer.alloc(1024 * 1024 + 1000), // inside the early-check allowance
    );

    expect(status).toBe(413);
    expect(completedLine(lines)?.res).toMatchObject({
      statusCode: 413,
      errorCode: 'FILE_TOO_LARGE',
      fileSizeMb: 1, // what had been received when the stream was cut off
      maxUploadMb: 1,
    });
  });
});

describe('error handling and logging', () => {
  it('turns an unexpected error into a generic 500 and logs the real cause', async () => {
    const { app, lines } = await appWithLogs();
    app.get('/boom', async () => {
      throw new Error('kaboom: internal detail');
    });

    const response = await app.inject({ method: 'GET', url: '/boom' });
    await app.close();

    // The client sees nothing about the cause...
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: 'Internal server error',
      code: 'UNEXPECTED',
    });
    expect(response.body).not.toContain('kaboom');

    // ...the log has all of it.
    const failed = failedLine(lines);
    expect(failed?.level).toBe(ERROR);
    expect(failed).toMatchObject({
      errorCode: 'UNEXPECTED',
      cause: { name: 'Error', message: 'kaboom: internal detail' },
      method: 'GET',
      url: '/boom',
    });
    expect(JSON.stringify(failed?.err)).toContain('kaboom: internal detail');
    expect(JSON.stringify(failed?.err)).toContain('at '); // a stack trace

    const completed = completedLine(lines);
    expect(completed?.level).toBe(ERROR);
    expect(completed?.res).toMatchObject({
      statusCode: 500,
      errorCode: 'UNEXPECTED',
    });
  });

  it('keeps the status of an unrecognised client error and logs its original code', async () => {
    const { app, lines } = await appWithLogs();
    app.get('/teapot', async () => {
      throw Object.assign(new Error('I am a teapot'), {
        statusCode: 418,
        code: 'SOME_NEW_CODE',
      });
    });

    const response = await app.inject({ method: 'GET', url: '/teapot' });
    await app.close();

    expect(response.statusCode).toBe(418);
    expect(response.json()).toEqual({
      error: 'I am a teapot',
      code: 'CLIENT_ERROR',
    });
    const failed = failedLine(lines);
    expect(failed?.level).toBe(WARN);
    expect(failed?.cause).toMatchObject({ code: 'SOME_NEW_CODE' });
  });

  it.each([
    ['no boundary in the header', 'multipart/form-data', 'Boundary not found'],
    [
      'a body that is cut off',
      `multipart/form-data; boundary=bnd`,
      'Unexpected end of multipart data',
    ],
  ])(
    'answers 400 MALFORMED_MULTIPART for %s (not a 500)',
    async (_name, contentType, expectedCause) => {
      const { app, lines } = await appWithLogs();
      const response = await app.inject({
        method: 'POST',
        url: '/file-upload',
        headers: { 'content-type': contentType },
        payload:
          '--bnd\r\nContent-Disposition: form-data; name="file"; filename="a.mp3"\r\n\r\nxxxx',
      });
      await app.close();

      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({
        error: 'Malformed multipart/form-data body',
        code: 'MALFORMED_MULTIPART',
      });
      expect(failedLine(lines)?.level).toBe(INFO);
      expect(JSON.stringify(failedLine(lines)?.cause)).toContain(expectedCause);
    },
  );

  it('answers unknown routes in the same { error, code } shape', async () => {
    const { app, lines } = await appWithLogs();
    const response = await app.inject({ method: 'GET', url: '/nope' });
    await app.close();

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: 'Not found', code: 'NOT_FOUND' });
    expect(completedLine(lines)?.res).toMatchObject({
      statusCode: 404,
      errorCode: 'NOT_FOUND',
    });
  });
});
