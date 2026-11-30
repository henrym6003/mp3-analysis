# MP3 Frame Counter: Plan & Glossary

## The goal
Build a small web server with one endpoint, `POST /file-upload`. You send it an MP3; it replies `{ "frameCount": 1234 }`. We must read the MP3 bytes ourselves (no MP3-parsing packages).

## Words you'll see
- **TypeScript**: JavaScript plus types (`number`, `string`, custom shapes). The compiler catches mistakes before you run the code.
- **Node.js**: runs JavaScript/TypeScript outside the browser, e.g. as a server.
- **npm / package**: npm downloads libraries ("packages") listed in `package.json`.
- **Framework (Fastify)**: a package that handles HTTP for us (routes, requests, responses) so we only write the logic. Express is the more famous alternative; Fastify is newer, faster and has better TypeScript support.
- **Multipart upload**: how browsers/curl send files in a request. A plugin (`@fastify/multipart`) unpacks it.
- **Vitest**: test runner. You write small functions that check the code returns the right answer.
- **ESLint / Prettier**: ESLint flags suspicious code; Prettier auto-formats it. The assignment asks for this "standardised tooling".
- **tsconfig.json**: settings for the TypeScript compiler (we'll use `strict` mode).

## How an MP3 works (the only hard part)
An MP3 is a long run of small **frames**, each starting with a 4-byte header:
1. First 11 bits are all 1s: the "sync word" marking a frame start.
2. Then bits say: MPEG version, layer, bitrate, sample rate, padding.
3. From those we compute the frame's length in bytes:
   `frameLength = floor(144 * bitrate / sampleRate) + padding`
4. Jump forward by that length; the next header should be there. Repeat until the file ends. The number of jumps = frame count.

Extras: files may begin with an **ID3v2 tag** (metadata; skip it using its size field) and end with a 128-byte **ID3v1 tag** (starts with `TAG`; stop there).

## Planned folder layout
```
src/
  server.ts            start the server
  routes/fileUpload.ts the /file-upload endpoint
  mp3/header.ts        decode one 4-byte frame header
  mp3/streamingCounter.ts  count frames as the upload streams in
tests/                 Vitest tests
README.md              how to run + curl example (final deliverable)
```

## Build order (one git commit each)
1. Project setup: `npm init`, TypeScript, ESLint, Prettier, Vitest.
2. Header decoder + tests.
3. Frame counter + tests (check against the sample file and `mediainfo`).
4. Fastify endpoint, upload handling, error responses.
5. Error handling: 400 not an MP3 / no file, 413 too large.
6. README with run/test instructions and notes on future improvements.

## Error handling & scale
- Clear JSON errors like `{ "error": "No file uploaded" }`.
- Read the file in chunks / stream instead of loading it all into memory; cap upload size.

## How we'll check it works
- `npm test`, `npm run lint`, `npm run build`.
- `curl -F "file=@sample.mp3" http://localhost:3000/file-upload` and compare with `mediainfo`.

## Open items
- Sample MP3 isn't in the folder yet; need it.
- Confirm Fastify is OK (default).
