# MP3 Frame Counter

A small TypeScript API whose main endpoint, `POST /file-upload`, accepts an MP3
(MPEG-1 Layer III) and responds with the number of audio frames in it:

```json
{ "frameCount": 6089 }
```

The MP3 frame parsing is written from scratch (`src/mp3/`); no package parses MP3 data.
Fastify is used only as the HTTP framework.

## Requirements

- Node.js 20+ (developed on Node 24)

## Run it

```bash
npm install
npm run dev          # watch mode on http://localhost:3000
# or
npm run build && npm start
```

Configuration (environment variables): `PORT` (default `3000`), `MAX_UPLOAD_MB` (default `200`).
`MAX_UPLOAD_MB` must be a positive number; anything else (`abc`, `0`, `-1`) makes the server exit at
startup with a clear message.

Timeouts (set in `src/app.ts`): a connection that sends no bytes for 60 seconds is dropped, and a
whole request may take at most 5 minutes (enough for a 200 MB upload on a 10 Mbps connection).

To try a different upload limit, set `MAX_UPLOAD_MB` when starting. For example, a 1 MB limit
(handy for seeing the 413 responses; the sample file is 1.39 MB, so it gets rejected):

```bash
MAX_UPLOAD_MB=1 npm run dev
```

(Inline `VAR=value` syntax works on macOS/Linux shells; on Windows set the variable first.)

## Try it

```bash
curl -F "file=@fixtures/sample.mp3" http://localhost:3000/file-upload
# {"frameCount":6089}
```

`-F` makes curl send a `multipart/form-data` request: it sets the `Content-Type` header
(including the random boundary that separates the parts) and `Content-Length` for you, so don't
set them by hand. `file=` is the form field name and `@` means "upload this file's contents".
A raw body (`curl --data-binary @file.mp3`) is not multipart and gets a `415`.

`/file-upload` requires a `Content-Length` header (curl, browsers and most HTTP clients send it
automatically; a chunked upload without one gets a 411) so an oversize upload is rejected before
any of the body is read.

A second endpoint, `POST /file-upload-v1`, is the earlier implementation (it writes the
upload to a temp file first). It returns identical results and is kept for comparison;
see `README-decisions.md`.

Errors are JSON in the form `{ "error": "..." }`:

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| 400    | No file attached, no MP3 frames found, or invalid `Content-Length` |
| 411    | No `Content-Length` header (`/file-upload` only)                   |
| 413    | File larger than `MAX_UPLOAD_MB`                                   |
| 415    | Request is not `multipart/form-data`                               |

## Logs

The server writes one JSON log line per request to stdout (Fastify's built-in pino logger).
When a request finishes, the `request completed` line has a `res` object with the result:

```text
{"level":30,"time":1795958716119,"pid":51555,"hostname":"mac.lan","reqId":"req-1","res":{"statusCode":200,"frameCount":6089,"fileSizeMb":1.39,"maxUploadMb":200},"responseTime":10.32,"msg":"request completed"}
```

| `res` field   | Meaning                                                                    |
| ------------- | -------------------------------------------------------------------------- |
| `statusCode`  | HTTP status returned                                                       |
| `frameCount`  | Frames counted (only on success)                                           |
| `fileSizeMb`  | Size of the uploaded file, 2 decimals (only once the whole file was read)  |
| `maxUploadMb` | The configured limit (`MAX_UPLOAD_MB`), so `fileSizeMb` is easy to compare |

`fileSizeMb` and `maxUploadMb` use the same unit (1 MB = 1024 × 1024 bytes). Fields that don't
apply are left out, for example:

```text
"res":{"statusCode":400,"fileSizeMb":0,"maxUploadMb":200}   not an MP3 (a tiny file rounds to 0)
"res":{"statusCode":413,"maxUploadMb":1}                    rejected early from Content-Length, body never read
```

Two more cases to know about: a `413` from a file that streamed past the limit (a small
`Content-Length`, then more data than the limit) also has no `fileSizeMb`, so it looks like the early
`413` above; and a `400` for "No file uploaded" has no `fileSizeMb` either, because no file was read.

Logging is on when running the server (`npm run dev` / `npm start`) and off in the tests.

## Test and check

```bash
npm test             # Vitest: header decoding, frame counting, endpoint
npm run lint         # ESLint
npm run typecheck    # tsc --noEmit
npm run format       # Prettier
```

Verification: the sample file's Xing header reports 6089 frames, and macOS
`afinfo fixtures/sample.mp3` reports 6089 audio packets, matching this API.

## How it works

1. Skip a leading ID3v2 tag (size is stored as four 7-bit "syncsafe" bytes).
2. Read a 4-byte frame header: sync bits, MPEG version, layer, bitrate, sample rate, padding.
3. Frame length = `floor(144 * bitrate / sampleRate) + padding`; jump ahead by that much.
4. Repeat until the end of the audio data (a trailing 128-byte ID3v1 `TAG` is excluded).
   Invalid headers trigger a byte-by-byte re-sync; a truncated last frame is not counted.
5. A leading Xing/Info/VBRI frame holds metadata, not audio, so it is not counted
   (this is what mediainfo does too).

Layout: `src/mp3/header.ts` (header decoding), `src/mp3/tags.ts` (ID3 / Xing helpers),
`src/mp3/streamingCounter.ts` (incremental counter used by `/file-upload`),
`src/mp3/frameCounter.ts` (file-based counter used by `/file-upload-v1`),
`src/routes/` (endpoints), `src/app.ts` (Fastify setup and error mapping).

## Scalability

`/file-upload` counts frames _as the upload streams in_: nothing is written to disk and memory
use is constant whatever the file size (only ~200 bytes of parser state plus the current chunk).
`/file-upload-v1` instead streams to a temp file and parses it with windowed random-access
reads; memory is also flat, but it costs disk space and a write-then-read round trip.

## With more time

- Validate frame continuity (require a few consecutive valid headers before trusting a sync)
  to make re-sync robust against false positives in corrupt files or trailing APE tags. ([#3](https://github.com/henrym6003/mp3-analysis/issues/3))
- Support MPEG-2/2.5 and other layers (out of scope here). ([#4](https://github.com/henrym6003/mp3-analysis/issues/4))
- Use the Xing frame count as a fast path/cross-check for VBR files. ([#5](https://github.com/henrym6003/mp3-analysis/issues/5))
- Reject non-MP3 uploads early (e.g. no frame within the first few hundred KB) instead of scanning the whole body. ([#6](https://github.com/henrym6003/mp3-analysis/issues/6))
- Rate limiting, graceful shutdown on SIGTERM, and a Dockerfile. ([#7](https://github.com/henrym6003/mp3-analysis/issues/7))
