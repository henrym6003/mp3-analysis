import type { FastifyInstance } from 'fastify';
import { HttpError } from '../httpError.js';
import { Mp3FrameStreamCounter } from '../mp3/streamingCounter.js';

interface FrameCountResponse {
  frameCount: number;
}

/**
 * POST /file-upload: accepts one multipart file field and responds with the
 * number of MPEG-1 Layer III frames in it.
 *
 * The upload is counted as it streams in: nothing is written to disk and
 * memory use is constant. (The temp-file version lives on at /file-upload-v1.)
 */
export async function fileUploadRoute(app: FastifyInstance): Promise<void> {
  app.post<{ Reply: FrameCountResponse }>('/file-upload', async (request) => {
    const upload = await request.file();
    if (!upload) {
      throw new HttpError(400, 'No file uploaded');
    }

    const counter = new Mp3FrameStreamCounter();
    // `for await` applies backpressure: we only pull the next chunk when ready.
    for await (const chunk of upload.file) {
      counter.push(chunk as Buffer);
    }
    // The multipart plugin cuts the stream off at the size limit rather than failing.
    if (upload.file.truncated) {
      throw new HttpError(413, 'File is too large');
    }

    return { frameCount: counter.finish() };
  });
}
