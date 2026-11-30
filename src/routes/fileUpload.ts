import type { FastifyPluginAsync } from 'fastify';
import { AppError, type ErrorCode } from '../errors.js';
import { Mp3FrameStreamCounter } from '../mp3/streamingCounter.js';

interface FrameCountResponse {
  frameCount: number;
}

export interface FileUploadRouteOptions {
  /** Maximum accepted file size in bytes. */
  maxUploadBytes: number;
}

/**
 * Content-Length covers the whole multipart body, which is a little bigger than
 * the file (boundaries + part headers, typically a few hundred bytes). This slack
 * stops a file just under the limit being rejected by the early check; the exact
 * limit is still enforced on the file itself while streaming.
 */
const MULTIPART_OVERHEAD_ALLOWANCE = 8 * 1024;

/**
 * POST /file-upload: accepts one multipart file field and responds with the
 * number of MPEG-1 Layer III frames in it.
 *
 * The upload is counted as it streams in: nothing is written to disk and
 * memory use is constant. (The temp-file version lives on at /file-upload-v1.)
 *
 * Size limits work in two layers:
 *  1. Early: Content-Length is required (411 if missing) and an oversize one is
 *     rejected with 413 before any of the body is read.
 *  2. Fallback: the multipart plugin still cuts the stream off at the limit,
 *     because a client can send a small Content-Length and then send more.
 */
export const fileUploadRoute: FastifyPluginAsync<
  FileUploadRouteOptions
> = async (app, { maxUploadBytes }) => {
  app.post<{ Reply: FrameCountResponse }>(
    '/file-upload',
    {
      onRequest: async (request, reply) => {
        const header = request.headers['content-length'];

        // Close the connection after rejecting so we don't keep reading (and
        // discarding) a huge body just to reuse the socket.
        const reject = (code: ErrorCode) => {
          void reply.header('connection', 'close');
          return new AppError(code);
        };

        if (header === undefined) {
          throw reject('LENGTH_REQUIRED');
        }
        const contentLength = Number(header);
        if (!Number.isInteger(contentLength) || contentLength < 0) {
          throw reject('INVALID_CONTENT_LENGTH');
        }
        if (contentLength > maxUploadBytes + MULTIPART_OVERHEAD_ALLOWANCE) {
          throw reject('FILE_TOO_LARGE');
        }
      },
    },
    async (request, reply) => {
      const upload = await request.file();
      if (!upload) {
        throw new AppError('NO_FILE');
      }

      const counter = new Mp3FrameStreamCounter();
      try {
        // `for await` applies backpressure: we only pull the next chunk when ready.
        for await (const chunk of upload.file) {
          counter.push(chunk);
        }
        // Fallback limit: the plugin cuts the stream off at the limit rather than failing.
        if (upload.file.truncated) {
          throw new AppError('FILE_TOO_LARGE');
        }
        const frameCount = counter.finish();
        reply.frameCount = frameCount; // included in the request log
        return { frameCount };
      } finally {
        // Recorded on success and failure alike, so the request log (and the
        // error handler) can say how much arrived and what was noticed about it.
        reply.fileSizeBytes = counter.bytesReceived;
        reply.mp3Diagnostics = counter.diagnostics;
      }
    },
  );
};
