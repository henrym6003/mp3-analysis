import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  ERROR_TABLE,
  classifyError,
  type ErrorCode,
  type LogLevel,
} from './errors.js';
import type { Mp3Diagnostics } from './mp3/streamingCounter.js';
import { fileUploadRoute } from './routes/fileUpload.js';
import { fileUploadV1Route } from './routes/fileUploadV1.js';

export interface AppOptions {
  /** Maximum accepted upload size in MB (1 MB = 1024 * 1024 bytes). Defaults to DEFAULT_MAX_UPLOAD_MB. */
  maxUploadMb?: number;
  /** Drop a connection that sends no bytes for this long (stalled uploads). Defaults to DEFAULT_CONNECTION_TIMEOUT_MS. */
  connectionTimeoutMs?: number;
  /** Maximum time for a whole request, e.g. a slow upload. Defaults to DEFAULT_REQUEST_TIMEOUT_MS. */
  requestTimeoutMs?: number;
  logger?: boolean;
  /** Where log lines are written (defaults to stdout). Mainly for tests. */
  logStream?: NodeJS.WritableStream;
}

declare module 'fastify' {
  interface FastifyReply {
    /** Set by the upload routes so the request log can include the result. */
    frameCount?: number;
    /** Bytes of the uploaded file received so far / in total. */
    fileSizeBytes?: number;
    /** Set by the error handler (or a hook) when the request failed. */
    errorCode?: ErrorCode;
    /** What the parser noticed about the file (junk, re-syncs, truncation). */
    mp3Diagnostics?: Mp3Diagnostics;
  }
}

const BYTES_PER_MB = 1024 * 1024;

/** Megabytes (1024 * 1024 bytes, same unit as MAX_UPLOAD_MB), to 2 decimals. */
const toMb = (bytes: number): number =>
  Math.round((bytes / BYTES_PER_MB) * 100) / 100;

/** The one place the default upload limit is defined. */
export const DEFAULT_MAX_UPLOAD_MB = 200;

/**
 * Fastify's own defaults are 0 (no limit), which lets a stalled or very slow
 * client hold a connection open forever. See README-decisions.md.
 * 5 minutes fits a 200 MB upload on a 10 Mbps connection (about 2.7 minutes).
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_CONNECTION_TIMEOUT_MS = 60 * 1000;

const LEVEL_RANK: Record<LogLevel, number> = { info: 0, warn: 1, error: 2 };

/**
 * Level of the "request completed" line: the worse of the error outcome and
 * what the parser noticed. Re-syncs and truncation suggest a damaged file (warn);
 * junk only at the start or end is common and benign (info).
 */
function completedLevel(reply: {
  errorCode?: ErrorCode;
  mp3Diagnostics?: Mp3Diagnostics;
}): LogLevel {
  const fromError = reply.errorCode
    ? ERROR_TABLE[reply.errorCode].level
    : 'info';
  const anomalies = reply.mp3Diagnostics?.anomalies ?? [];
  const fromFile: LogLevel =
    anomalies.includes('RESYNC') || anomalies.includes('TRUNCATED_FINAL_FRAME')
      ? 'warn'
      : 'info';
  return LEVEL_RANK[fromError] >= LEVEL_RANK[fromFile] ? fromError : fromFile;
}

export async function buildApp(
  options: AppOptions = {},
): Promise<FastifyInstance> {
  const maxUploadMb = options.maxUploadMb ?? DEFAULT_MAX_UPLOAD_MB;
  const maxUploadBytes = maxUploadMb * BYTES_PER_MB;

  const app = Fastify({
    connectionTimeout:
      options.connectionTimeoutMs ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    requestTimeout: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    // We log "incoming request" / "request completed" ourselves (see hooks below)
    // so the completed line can be logged at warn when a file looks damaged.
    disableRequestLogging: true,
    logger: options.logger
      ? {
          ...(options.logStream && { stream: options.logStream }),
          serializers: {
            // The `res` object of the "request completed" log line: status, the
            // error code or result, the file size, anything odd about the file,
            // and the configured upload limit.
            res: (reply) => ({
              statusCode: reply.statusCode,
              ...(reply.errorCode !== undefined && {
                errorCode: reply.errorCode,
              }),
              ...(reply.frameCount !== undefined && {
                frameCount: reply.frameCount,
              }),
              ...(reply.fileSizeBytes !== undefined && {
                fileSizeMb: toMb(reply.fileSizeBytes),
              }),
              // Only when there is something to say: anomalies, or a file we
              // rejected as not an MP3 (e.g. an ID3 tag that swallowed the whole file).
              ...(reply.mp3Diagnostics &&
                (reply.mp3Diagnostics.anomalies.length > 0 ||
                  reply.errorCode === 'NOT_MP3') && {
                  mp3: reply.mp3Diagnostics,
                }),
              maxUploadMb,
            }),
          },
        }
      : false,
  });
  app.decorateReply('frameCount', undefined);
  app.decorateReply('fileSizeBytes', undefined);
  app.decorateReply('errorCode', undefined);
  app.decorateReply('mp3Diagnostics', undefined);

  app.addHook('onRequest', async (request) => {
    request.log.info({ req: request }, 'incoming request');
  });
  app.addHook('onResponse', async (request, reply) => {
    request.log[completedLevel(reply)](
      { res: reply, responseTime: reply.elapsedTime },
      'request completed',
    );
  });

  await app.register(multipart, {
    limits: { files: 1, fileSize: maxUploadBytes },
  });

  // The one place every failure passes through. It classifies the error into a
  // stable code (src/errors.ts), answers the client with a safe message and
  // that code, and logs the underlying detail for anything we do not yet fully
  // understand. See README-decisions.md ("Iterating on UNEXPECTED errors").
  app.setErrorHandler((error, request, reply) => {
    const classified = classifyError(error, {
      clientGone: request.raw.destroyed,
    });
    reply.errorCode = classified.code;

    if (classified.detailed) {
      request.log[classified.level](
        {
          err: error,
          errorCode: classified.code,
          cause: classified.cause,
          method: request.method,
          url: request.url,
          contentLength: request.headers['content-length'],
          bytesReceived: reply.fileSizeBytes,
        },
        'request failed',
      );
    }
    return reply
      .status(classified.statusCode)
      .send({ error: classified.message, code: classified.code });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.errorCode = 'NOT_FOUND';
    return reply
      .status(ERROR_TABLE.NOT_FOUND.statusCode)
      .send({ error: ERROR_TABLE.NOT_FOUND.message, code: 'NOT_FOUND' });
  });

  await app.register(fileUploadRoute, { maxUploadBytes });
  await app.register(fileUploadV1Route);
  return app;
}
