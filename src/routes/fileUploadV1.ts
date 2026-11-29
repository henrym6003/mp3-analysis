import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../httpError.js';
import { countFrames, fileHandleSource } from '../mp3/frameCounter.js';

interface FrameCountResponse {
  frameCount: number;
}

/**
 * POST /file-upload-v1: accepts one multipart file field and responds with the
 * number of MPEG-1 Layer III frames in it.
 *
 * V1 (kept for comparison; see README-decisions.md): the upload is streamed to
 * a temp file and then parsed with random-access reads. Memory stays flat, but
 * every upload costs disk space and a write-then-read round trip.
 * The current implementation is POST /file-upload (no disk, see fileUpload.ts).
 */
export async function fileUploadV1Route(app: FastifyInstance): Promise<void> {
  app.post<{ Reply: FrameCountResponse }>(
    '/file-upload-v1',
    async (request, reply) => {
      const upload = await request.file();
      if (!upload) {
        throw new HttpError(400, 'No file uploaded');
      }

      const dir = await mkdtemp(join(tmpdir(), 'mp3-upload-'));
      const path = join(dir, randomUUID());
      try {
        await pipeline(upload.file, createWriteStream(path));
        // The multipart plugin cuts the stream off at the size limit rather than failing.
        if (upload.file.truncated) {
          throw new HttpError(413, 'File is too large');
        }

        const handle = await open(path, 'r');
        try {
          const source = await fileHandleSource(handle);
          reply.fileSizeBytes = source.size; // included in the request log
          const frameCount = await countFrames(source);
          reply.frameCount = frameCount; // included in the request log
          return { frameCount };
        } finally {
          await handle.close();
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
}
