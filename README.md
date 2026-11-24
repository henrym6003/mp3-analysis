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

## Try it

```bash
curl -F "file=@fixtures/sample.mp3" http://localhost:3000/file-upload
# {"frameCount":6089}
```

Errors are JSON in the form `{ "error": "..." }`:

| Status | When                                             |
| ------ | ------------------------------------------------ |
| 400    | No file attached, or no MP3 frames found in file |
| 413    | File larger than `MAX_UPLOAD_MB`                 |
| 415    | Request is not `multipart/form-data`             |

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

Layout: `src/mp3/header.ts` (header decoding), `src/mp3/frameCounter.ts` (walking the file),
`src/routes/fileUpload.ts` (endpoint), `src/app.ts` (Fastify setup and error mapping).

## Scalability

Uploads are streamed to a temp file and parsed with windowed random-access reads (64 KB),
so memory use stays flat regardless of file size. The temp file is deleted afterwards.

## With more time

- Validate frame continuity (require a few consecutive valid headers before trusting a sync)
  to make re-sync robust against false positives in corrupt files or trailing APE tags.
- Support MPEG-2/2.5 and other layers (out of scope here).
- Use the Xing frame count as a fast path/cross-check for VBR files.
- Stream-parse during upload instead of after, to avoid the temp file.
- Rate limiting, request timeouts, and a Dockerfile.
