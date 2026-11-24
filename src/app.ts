import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { HttpError } from './httpError.js';
import { InvalidMp3Error } from './mp3/errors.js';
import { fileUploadRoute } from './routes/fileUpload.js';
import { fileUploadV1Route } from './routes/fileUploadV1.js';

export interface AppOptions {
  /** Maximum accepted upload size in bytes. */
  maxUploadBytes?: number;
  logger?: boolean;
}

const DEFAULT_MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

/** Maps known failures to a status code + friendly message. */
function toHttpError(error: unknown): { statusCode: number; message: string } {
  if (error instanceof HttpError) {
    return { statusCode: error.statusCode, message: error.message };
  }
  if (error instanceof InvalidMp3Error) {
    return { statusCode: 400, message: error.message };
  }
  const { code } = error as { code?: string };
  switch (code) {
    case 'FST_REQ_FILE_TOO_LARGE':
      return { statusCode: 413, message: 'File is too large' };
    case 'FST_INVALID_MULTIPART_CONTENT_TYPE':
      return {
        statusCode: 415,
        message: 'Request must be multipart/form-data with a file field',
      };
    default:
      return { statusCode: 500, message: 'Internal server error' };
  }
}

export async function buildApp(
  options: AppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });

  const maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;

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
