import { describe, expect, it } from 'vitest';
import {
  AppError,
  ERROR_TABLE,
  classifyError,
  type ErrorCode,
} from '../src/errors.js';
import { InvalidMp3Error } from '../src/mp3/errors.js';

const withCode = (message: string, code: string, statusCode?: number) =>
  Object.assign(new Error(message), { code, statusCode });

describe('classifyError', () => {
  it.each(Object.keys(ERROR_TABLE) as ErrorCode[])(
    'an AppError(%s) keeps its code, status and public message',
    (code) => {
      const result = classifyError(new AppError(code));
      expect(result.code).toBe(code);
      expect(result.statusCode).toBe(ERROR_TABLE[code].statusCode);
      expect(result.message).toBe(ERROR_TABLE[code].message);
    },
  );

  it.each<[string, unknown, ErrorCode]>([
    ['InvalidMp3Error', new InvalidMp3Error('whatever'), 'NOT_MP3'],
    [
      'multipart file size limit',
      withCode('too big', 'FST_REQ_FILE_TOO_LARGE'),
      'FILE_TOO_LARGE',
    ],
    [
      'multipart content type',
      withCode('x', 'FST_INVALID_MULTIPART_CONTENT_TYPE'),
      'UNSUPPORTED_MEDIA_TYPE',
    ],
    [
      'unsupported media type',
      withCode('x', 'FST_ERR_CTP_INVALID_MEDIA_TYPE', 415),
      'UNSUPPORTED_MEDIA_TYPE',
    ],
    ['connection reset', withCode('x', 'ECONNRESET'), 'CLIENT_ABORTED'],
    [
      'premature close',
      withCode('x', 'ERR_STREAM_PREMATURE_CLOSE'),
      'CLIENT_ABORTED',
    ],
    [
      'missing boundary',
      new Error('Multipart: Boundary not found'),
      'MALFORMED_MULTIPART',
    ],
    [
      'cut-off body',
      new Error('Unexpected end of multipart data'),
      'MALFORMED_MULTIPART',
    ],
  ])('recognises %s', (_name, error, expected) => {
    expect(classifyError(error).code).toBe(expected);
  });

  it('treats a cut-off body as an abort when the client has gone', () => {
    const error = new Error('Unexpected end of multipart data');
    expect(classifyError(error, { clientGone: true }).code).toBe(
      'CLIENT_ABORTED',
    );
    expect(classifyError(error, { clientGone: false }).code).toBe(
      'MALFORMED_MULTIPART',
    );
  });

  it('keeps the status and message of an unrecognised 4xx, and the original code', () => {
    const result = classifyError(withCode('odd request', 'FST_NEW_THING', 422));
    expect(result).toMatchObject({
      code: 'CLIENT_ERROR',
      statusCode: 422,
      message: 'odd request',
      detailed: true,
      cause: { code: 'FST_NEW_THING' },
    });
  });

  it.each([
    ['a plain Error', new Error('db exploded')],
    ['a 5xx with a status', withCode('x', 'FST_ERR_X', 503)],
    ['a string', 'oops'],
    ['undefined', undefined],
    ['null', null],
  ])(
    'classifies %s as UNEXPECTED with a generic public message',
    (_n, error) => {
      expect(classifyError(error)).toMatchObject({
        code: 'UNEXPECTED',
        statusCode: 500,
        message: 'Internal server error', // never the underlying message
        level: 'error',
        detailed: true,
      });
    },
  );

  it('only logs a separate detail line for outcomes we do not fully understand', () => {
    const detailed = (Object.keys(ERROR_TABLE) as ErrorCode[]).filter(
      (code) => ERROR_TABLE[code].detailed,
    );
    expect(detailed.sort()).toEqual(
      [
        'CLIENT_ABORTED',
        'CLIENT_ERROR',
        'MALFORMED_MULTIPART',
        'UNEXPECTED',
      ].sort(),
    );
  });
});
