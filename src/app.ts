import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { HttpError } from './httpError.js';
import { InvalidMp3Error } from './mp3/errors.js';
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
    /** Size of the uploaded file, once known. */
    fileSizeBytes?: number;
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

/** Maps known failures to a status code + friendly message. */
function toHttpError(error: unknown): { statusCode: number; message: string } {
  if (error instanceof HttpError) {
    return { statusCode: error.statusCode, message: error.message };
  }
  if (error instanceof InvalidMp3Error) {
    return { statusCode: 400, message: error.message };
  }
  const { code, statusCode } = error as { code?: string; statusCode?: number };
  switch (code) {
    case 'FST_REQ_FILE_TOO_LARGE':
      return { statusCode: 413, message: 'File is too large' };
    case 'FST_INVALID_MULTIPART_CONTENT_TYPE':
    case 'FST_ERR_CTP_INVALID_MEDIA_TYPE': // e.g. a raw body: curl --data-binary
      return {
        statusCode: 415,
        message: 'Request must be multipart/form-data with a file field',
      };
    default:
      // Other client errors raised by Fastify itself (bad headers, etc.) keep their 4xx.
      if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
        return { statusCode, message: (error as Error).message };
      }
      return { statusCode: 500, message: 'Internal server error' };
  }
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
    logger: options.logger
      ? {
          ...(options.logStream && { stream: options.logStream }),
          serializers: {
            // Extends the `res` object of the "request completed" log line with
            // the result, the file size and the configured upload limit.
            res: (reply) => ({
              statusCode: reply.statusCode,
              ...(reply.frameCount !== undefined && {
                frameCount: reply.frameCount,
              }),
              ...(reply.fileSizeBytes !== undefined && {
                fileSizeMb: toMb(reply.fileSizeBytes),
              }),
              maxUploadMb,
            }),
          },
        }
      : false,
  });
  app.decorateReply('frameCount', undefined);
  app.decorateReply('fileSizeBytes', undefined);

  await app.register(multipart, {
    limits: { files: 1, fileSize: maxUploadBytes },
  });

  app.setErrorHandler((error, request, reply) => {
    const { statusCode, message } = toHttpError(error);
    if (statusCode >= 500) request.log.error(error);
    return reply.status(statusCode).send({ error: message });
  });

  await app.register(fileUploadRoute, { maxUploadBytes });
  await app.register(fileUploadV1Route);
  return app;
}
