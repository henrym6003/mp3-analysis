import type { FastifyPluginAsync } from 'fastify';
import { HttpError } from '../httpError.js';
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
        const reject = (statusCode: number, message: string) => {
          void reply.header('connection', 'close');
          return new HttpError(statusCode, message);
        };

        if (header === undefined) {
          throw reject(411, 'Content-Length header is required');
        }
        const contentLength = Number(header);
        if (!Number.isInteger(contentLength) || contentLength < 0) {
          throw reject(400, 'Invalid Content-Length header');
        }
        if (contentLength > maxUploadBytes + MULTIPART_OVERHEAD_ALLOWANCE) {
          throw reject(413, 'File is too large');
        }
      },
    },
    async (request, reply) => {
      const upload = await request.file();
      if (!upload) {
        throw new HttpError(400, 'No file uploaded');
      }

      const counter = new Mp3FrameStreamCounter();
      // `for await` applies backpressure: we only pull the next chunk when ready.
      for await (const chunk of upload.file) {
        counter.push(chunk);
      }
      // Fallback limit: the plugin cuts the stream off at the limit rather than failing.
      if (upload.file.truncated) {
        throw new HttpError(413, 'File is too large');
      }
      reply.fileSizeBytes = counter.bytesReceived; // included in the request log

      const frameCount = counter.finish();
      reply.frameCount = frameCount; // included in the request log
      return { frameCount };
    },
  );
};
