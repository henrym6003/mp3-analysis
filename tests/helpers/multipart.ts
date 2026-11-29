/** Builds multipart/form-data request bodies for endpoint tests. */

export const BOUNDARY = '----test-boundary';

export const multipartHeaders = {
  'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
};

/** A multipart body with a single `file` part holding `content`. */
export function multipartBody(content: Buffer, filename = 'a.mp3'): Buffer {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: audio/mpeg\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}
