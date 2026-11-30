# MP3 Frame Counter

A small TypeScript API with one endpoint, `POST /file-upload`, that accepts an MP3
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

Errors are JSON in the form `{ "error": "<message>", "code": "<CODE>" }`. The message is safe to
show to a user; the `code` is stable, so clients can branch on it:

| Code                     | Status | When                                                                |
| ------------------------ | ------ | ------------------------------------------------------------------- |
| `NO_FILE`                | 400    | No file attached                                                    |
| `NOT_MP3`                | 400    | No MPEG-1 Layer III frames found in the file                        |
| `MALFORMED_MULTIPART`    | 400    | The multipart body is broken (no boundary, cut off, ...)            |
| `INVALID_CONTENT_LENGTH` | 400    | `Content-Length` is negative, fractional or not a number            |
| `LENGTH_REQUIRED`        | 411    | No `Content-Length` header (`/file-upload` only)                    |
| `FILE_TOO_LARGE`         | 413    | File larger than `MAX_UPLOAD_MB`                                    |
| `UNSUPPORTED_MEDIA_TYPE` | 415    | Request is not `multipart/form-data`                                |
| `NOT_FOUND`              | 404    | Unknown route                                                       |
| `CLIENT_ERROR`           | 4xx    | A client error we have no specific rule for yet (status from cause) |
| `UNEXPECTED`             | 500    | Anything else. The response is generic; the cause is in the logs.   |

(`CLIENT_ABORTED` also exists, for a client that disconnects mid-upload. Nobody is left to receive
a response, so it only appears in the logs.) How `UNEXPECTED` is investigated and narrowed down is
described in `README-decisions.md`.

A file that is damaged but still contains frames is **not** an error: it returns `200` with the
frames that could be counted, and what was skipped is recorded in the logs (see below).

## Logs

The server writes JSON log lines to stdout (Fastify's pino logger), at least two per request:

- `incoming request`
- `request completed`: always has a `res` object describing the outcome.
- `request failed`: only for outcomes we don't fully understand yet (`UNEXPECTED`, `CLIENT_ERROR`,
  `CLIENT_ABORTED`, `MALFORMED_MULTIPART`). It carries the underlying error (with stack), its original
  `code`, the URL, `Content-Length` and how many bytes had arrived.

```text
{"level":30,"time":1795958716119,"pid":51555,"hostname":"mac.lan","reqId":"req-1","res":{"statusCode":200,"frameCount":6089,"fileSizeMb":1.39,"maxUploadMb":200},"responseTime":10.32,"msg":"request completed"}
```

| `res` field   | Meaning                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| `statusCode`  | HTTP status returned                                                                                          |
| `errorCode`   | The error code (see the table above); absent on success                                                       |
| `frameCount`  | Frames counted (only on success)                                                                              |
| `fileSizeMb`  | Bytes received, 2 decimals. For an upload cut off at the limit, how much arrived. Absent if no file was read. |
| `mp3`         | What the parser noticed about the file (see below); only when there is something to report                    |
| `maxUploadMb` | The configured limit (`MAX_UPLOAD_MB`), so `fileSizeMb` is easy to compare                                    |

`fileSizeMb` and `maxUploadMb` use the same unit (1 MB = 1024 × 1024 bytes).

**Log level of `request completed`** tells you where to look:

| Level   | Meaning                                                                                                                |
| ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `info`  | Success, an ordinary client mistake (`NOT_MP3`, `FILE_TOO_LARGE`, ...), or only benign junk at the start/end of a file |
| `warn`  | A file that looks damaged (`RESYNC`, `TRUNCATED_FINAL_FRAME`), a client that disconnected, or an unrecognised 4xx      |
| `error` | `UNEXPECTED`: something we did not anticipate                                                                          |

**`mp3` (streaming endpoint `/file-upload` only):** `anomalies` lists `LEADING_JUNK`, `RESYNC`,
`TRAILING_JUNK` and/or `TRUNCATED_FINAL_FRAME`, next to counters such as `resyncCount`,
`resyncSkippedBytes`, `trailingJunkBytes` and `truncatedFinalFrameBytes`. For example a file with
400 wiped bytes in the middle:

```text
"res":{"statusCode":200,"frameCount":6087,"fileSizeMb":1.39,"mp3":{"anomalies":["RESYNC"],"resyncCount":1,"resyncSkippedBytes":522,...},"maxUploadMb":200}
```

It is also included when a file is rejected as `NOT_MP3`, to show why (for example an ID3 tag that
claims to be larger than the whole file).

Handy queries (with [`jq`](https://jqlang.github.io/jq/)):

```bash
npm start | jq -c 'select(.level >= 40)'                                                 # warnings and errors
npm start | jq -c 'select(.msg == "request completed" and .res.errorCode == "UNEXPECTED")' # unexpected failures
npm start | jq -c 'select(.res.mp3.anomalies != null) | .res'                            # files with anomalies
```

Logging is on when running the server (`npm run dev` / `npm start`) and off in the tests. A crash
outside any request (an unhandled rejection or uncaught exception) is logged at `fatal` before the
process exits.

## Test and check

```bash
npm test             # Vitest: header decoding, frame counting, endpoint
npm run lint         # ESLint
npm run typecheck    # tsc --noEmit
npm run format       # Prettier
```

The tests use three kinds of data (details in `fixtures/README.md`):

- **Real MP3 files** in `fixtures/` (the assessment sample plus small Creative Commons files: mono,
  stereo, 44.1 and 32 kHz, with and without an Info frame, and files that must be rejected).
  Expected frame counts were checked against MediaInfo.
- **Variants built from those files while the tests run**: tags stripped or appended, files joined,
  sections wiped out, cut-off files.
- **Synthetic frames** (`tests/helpers/mp3Fixtures.ts`) for every bitrate, sample rate, channel mode
  and padding combination, and for junk, truncation and false-header cases.

Verification: the sample file's Xing header reports 6089 frames, and macOS
`afinfo fixtures/sample.mp3` reports 6089 audio packets, matching this API. MediaInfo agrees too
(`mediainfo --ParseSpeed=1 --Inform="Audio;%FrameCount%" file.mp3`; `--ParseSpeed=1` makes it count
frames instead of reading the Xing header). It also matched on versions of the sample with the
ID3 tag and Xing frame removed, a trailing ID3v1 tag, junk appended, three copies joined together
and damaged sections, and on eleven other real MPEG-1 files (mono and stereo, 32, 44.1 and 48 kHz,
CBR and VBR, ID3v2.2 and v2.4 tags). MPEG-2 and MPEG-2.5 files are valid MP3s that MediaInfo counts
but are out of scope here, so they are rejected as `NOT_MP3`. Where it differs: MediaInfo counts a partial last frame and repeats a Xing
header's count for a damaged file, whereas this API counts the complete frames actually present.

## How it works

1. Skip a leading ID3v2 tag (size is stored as four 7-bit "syncsafe" bytes).
2. Read a 4-byte frame header: sync bits, MPEG version, layer, bitrate, sample rate, padding.
3. Frame length = `floor(144 * bitrate / sampleRate) + padding`; jump ahead by that much.
   A header only counts as a frame when the next two headers line up exactly where each frame
   ends. Random or non-MP3 data contains header-like bytes by chance (about one per 50 KB, and
   real MPEG-2 audio even more often), but real frames chain, so chance matches are rejected as
   junk. Once a chain is confirmed, each following header is simply expected at the end of the
   previous frame.
4. Repeat until the end of the audio data (a trailing 128-byte ID3v1 `TAG` is excluded).
   Invalid headers trigger a byte-by-byte re-sync; a truncated last frame is not counted.
5. A leading Xing/Info/VBRI frame holds metadata, not audio, so it is not counted
   (this is what mediainfo does too).

Layout: `src/mp3/header.ts` (header decoding), `src/mp3/tags.ts` (ID3 / Xing helpers),
`src/mp3/streamingCounter.ts` (the incremental counter),
`src/routes/` (endpoints), `src/app.ts` (Fastify setup and error mapping).

## Scalability

`/file-upload` counts frames _as the upload streams in_: nothing is written to disk and memory
use is constant whatever the file size (a few KB of parser state at most, plus the current chunk).

## With more time

- Support MPEG-2/2.5 and other layers (out of scope here). ([#4](https://github.com/henrym6003/mp3-analysis/issues/4))
- Use the Xing frame count as a fast path/cross-check for VBR files. ([#5](https://github.com/henrym6003/mp3-analysis/issues/5))
- Reject non-MP3 uploads early (e.g. no frame within the first few hundred KB) instead of scanning the whole body. ([#6](https://github.com/henrym6003/mp3-analysis/issues/6))
- Rate limiting, graceful shutdown on SIGTERM, and a Dockerfile. ([#7](https://github.com/henrym6003/mp3-analysis/issues/7))
