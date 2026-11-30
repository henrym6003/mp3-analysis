import { InvalidMp3Error } from './mp3/errors.js';

/**
 * Every outcome we can tell apart gets a stable code. The code is returned to
 * the client (`{ error, code }`) and logged, so failures can be filtered and
 * counted without parsing messages.
 *
 * Adding handling for a new failure mode (see README-decisions.md):
 *   1. add the code to `ErrorCode` and a row to `ERROR_TABLE`,
 *   2. add a rule to `classifyError` that recognises it,
 *   3. add a test in tests/errors.test.ts.
 */
export type ErrorCode =
  | 'NO_FILE'
  | 'NOT_MP3'
  | 'MALFORMED_MULTIPART'
  | 'INVALID_CONTENT_LENGTH'
  | 'LENGTH_REQUIRED'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'NOT_FOUND'
  | 'CLIENT_ABORTED'
  | 'CLIENT_ERROR'
  | 'UNEXPECTED';

export type LogLevel = 'info' | 'warn' | 'error';

interface ErrorDefinition {
  statusCode: number;
  /** Safe, public message sent to the client. */
  message: string;
  /** Log level of the "request completed" line for this outcome. */
  level: LogLevel;
  /**
   * Also write a separate "request failed" line with the underlying error
   * (stack, original code, request context). Used for anything we do not yet
   * fully understand, so the cause is not lost.
   */
  detailed: boolean;
}

export const ERROR_TABLE: Record<ErrorCode, ErrorDefinition> = {
  NO_FILE: {
    statusCode: 400,
    message: 'No file uploaded',
    level: 'info',
    detailed: false,
  },
  NOT_MP3: {
    statusCode: 400,
    message: 'No MPEG-1 Layer III frames found in file',
    level: 'info',
    detailed: false,
  },
  MALFORMED_MULTIPART: {
    statusCode: 400,
    message: 'Malformed multipart/form-data body',
    level: 'info',
    detailed: true, // the underlying message says which way it was malformed
  },
  INVALID_CONTENT_LENGTH: {
    statusCode: 400,
    message: 'Invalid Content-Length header',
    level: 'info',
    detailed: false,
  },
  LENGTH_REQUIRED: {
    statusCode: 411,
    message: 'Content-Length header is required',
    level: 'info',
    detailed: false,
  },
  FILE_TOO_LARGE: {
    statusCode: 413,
    message: 'File is too large',
    level: 'info',
    detailed: false,
  },
  UNSUPPORTED_MEDIA_TYPE: {
    statusCode: 415,
    message: 'Request must be multipart/form-data with a file field',
    level: 'info',
    detailed: false,
  },
  NOT_FOUND: {
    statusCode: 404,
    message: 'Not found',
    level: 'info',
    detailed: false,
  },
  CLIENT_ABORTED: {
    // The client has gone, so this status is only ever seen in logs.
    statusCode: 499,
    message: 'Client closed the request before it completed',
    level: 'warn',
    detailed: true,
  },
  CLIENT_ERROR: {
    // A 4xx raised by Fastify/Node that we have no specific rule for yet.
    // The status and message are taken from the underlying error.
    statusCode: 400,
    message: 'Bad request',
    level: 'warn',
    detailed: true,
  },
  UNEXPECTED: {
    statusCode: 500,
    message: 'Internal server error',
    level: 'error',
    detailed: true,
  },
};

/** Thrown by our own code for a known failure. */
export class AppError extends Error {
  constructor(readonly code: ErrorCode) {
    super(ERROR_TABLE[code].message);
    this.name = 'AppError';
  }
}

export interface ClassifiedError {
  code: ErrorCode;
  statusCode: number;
  message: string;
  level: LogLevel;
  detailed: boolean;
  /** The underlying error, reduced to what is useful in a log line. */
  cause: { name?: string; code?: string; message?: string };
}

/** Stream/socket errors that mean the client went away mid-request. */
const ABORT_CODES = new Set([
  'ECONNRESET',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ABORT_ERR',
]);

/**
 * The multipart parser (busboy) throws plain `Error`s with no `code`, so these
 * are recognised by message.
 */
const MALFORMED_MULTIPART_MESSAGES = [
  /^Multipart: Boundary not found/i,
  /^Unexpected end of (multipart )?data/i,
  /^Unexpected end of form/i,
  /^Malformed part header/i,
];

function classified(
  code: ErrorCode,
  cause: ClassifiedError['cause'],
  override: Partial<Pick<ClassifiedError, 'statusCode' | 'message'>> = {},
): ClassifiedError {
  const { statusCode, message, level, detailed } = ERROR_TABLE[code];
  return { code, statusCode, message, level, detailed, cause, ...override };
}

/**
 * The single place that turns anything thrown into an error code.
 * Order matters: our own errors first, then what we know about third-party
 * errors, then generic buckets. Anything unrecognised is UNEXPECTED, so new
 * failure modes show up in the logs instead of being silently mislabelled.
 */
export function classifyError(
  error: unknown,
  context: { clientGone?: boolean } = {},
): ClassifiedError {
  const e = (error ?? {}) as {
    name?: string;
    code?: string;
    statusCode?: number;
    message?: string;
  };
  const cause = { name: e.name, code: e.code, message: e.message };

  if (error instanceof AppError) return classified(error.code, cause);
  if (error instanceof InvalidMp3Error) return classified('NOT_MP3', cause);

  if (e.code !== undefined && ABORT_CODES.has(e.code)) {
    return classified('CLIENT_ABORTED', cause);
  }
  switch (e.code) {
    case 'FST_REQ_FILE_TOO_LARGE':
      return classified('FILE_TOO_LARGE', cause);
    case 'FST_INVALID_MULTIPART_CONTENT_TYPE':
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE': // e.g. a raw body: curl --data-binary
      return classified('UNSUPPORTED_MEDIA_TYPE', cause);
  }

  if (
    e.message !== undefined &&
    MALFORMED_MULTIPART_MESSAGES.some((pattern) => pattern.test(e.message!))
  ) {
    // A body cut short because the client disconnected looks the same as a
    // malformed one, so check whether the connection is still there.
    return classified(
      context.clientGone ? 'CLIENT_ABORTED' : 'MALFORMED_MULTIPART',
      cause,
    );
  }

  if (e.statusCode !== undefined && e.statusCode >= 400 && e.statusCode < 500) {
    return classified('CLIENT_ERROR', cause, {
      statusCode: e.statusCode,
      message: e.message ?? ERROR_TABLE.CLIENT_ERROR.message,
    });
  }

  return classified('UNEXPECTED', cause);
}
