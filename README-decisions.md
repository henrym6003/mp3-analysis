# Key Decisions

A running log of the main design decisions, why they were made, and what the trade-offs are.

---

## 1. `MAX_UPLOAD_MB` defaults to 200 MB

**Where:** `src/server.ts` (env var `MAX_UPLOAD_MB`, default `200`) and `src/app.ts` (`limits.fileSize`).

### What it does
Fastify's multipart plugin stops accepting a file once it exceeds the limit. We detect the
cut-off (`upload.file.truncated`) and respond `413 { "error": "File is too large" }`.
It can be changed per deployment without a code change.

### Why 200 MB
This was a judgement call, not a measured number. The reasoning:

- **Real MP3s are small.** The sample is 1.4 MB for about 2.6 minutes. Roughly 1 MB per minute
  at 128 kbps and 2.4 MB per minute at 320 kbps.
- **We want to allow the long tail.** 200 MB is about 3.5 hours at 128 kbps, or about 80 minutes
  at 320 kbps. That covers DJ mixes, podcasts and audiobook chapters, so a legitimate user
  should not hit the limit.
- **We want a ceiling.** Without one, one client can fill the disk, because uploads are
  written to a temp file. The limit is the only thing bounding the cost of a single request.
- **Memory is not the constraint.** Uploads are counted as they stream in (see decision 2), so
  memory use is flat whatever the file size. The limit protects *time and connections*, not RAM.
  (On `/file-upload-v1` it also bounds temp-disk use, since that version writes the upload to disk.)

If real traffic only ever sees files under 50 MB, a lower limit (say 50 MB) would be safer.
Lower is better as long as no legitimate upload gets rejected.

### How it relates to timeouts and open connections
The size limit and the timeouts are two halves of the same protection. A big upload holds
a connection, a temp file and a request handler open for as long as it takes to arrive.

Upload time is size divided by the client's bandwidth:

| Client upload speed | Time to send 200 MB |
| ------------------- | ------------------- |
| 100 Mbps            | about 16 seconds    |
| 10 Mbps             | about 2.7 minutes   |
| 1 Mbps              | about 27 minutes    |

So the limit sets the *maximum time a connection may legitimately stay open*, and the
timeouts decide how long we are willing to wait.

**Current server timeouts** (checked against the installed Fastify 5 / Node 24):

| Setting             | Value          | Meaning                                                             |
| ------------------- | -------------- | ------------------------------------------------------------------- |
| `requestTimeout`    | 0 (no limit)   | Fastify overrides Node's 300 s default. A request may take forever. |
| `connectionTimeout` | 0 (no limit)   | Idle sockets are never closed on a timer.                           |
| `keepAliveTimeout`  | 72 s           | Idle connections *between* requests are closed after 72 s.          |
| `headersTimeout`    | 60 s (Node)    | Client must send headers within 60 s.                               |

### Known gap (not yet addressed)
Because `requestTimeout` is `0`, a slow or stalled client can send one byte every few
seconds and keep a connection plus a partially written temp file open indefinitely
(a "slowloris"-style problem). The 200 MB cap does not prevent this on its own, since it
limits *bytes*, not *time*. Many such connections could exhaust file descriptors (and, on v1, temp disk).

**Recommended fix:** set a `requestTimeout` to the longest upload we are happy to allow
(for example 5 minutes, which suits clients on 10 Mbps or better for 200 MB) and keep the
size limit in line with it. If we raise `MAX_UPLOAD_MB`, the timeout must rise with it, or
slow-but-honest clients start failing mid-upload.

### Other things to keep in mind
- **No concurrency cap.** `/file-upload` uses no disk, so this is only about open connections.
  On `/file-upload-v1`, temp-disk use is up to (concurrent uploads) × 200 MB, so ten
  simultaneous maximum-size uploads is roughly 2 GB. Its temp files are deleted in a `finally`
  block, even on errors.
- **Proxies have their own limits.** In production, a reverse proxy or load balancer in front
  of this service usually enforces its *own* body-size and idle-timeout limits (for example
  nginx's `client_max_body_size` defaults to 1 MB, and many load balancers close connections
  after about 60 s). Those would reject uploads before our 200 MB limit is ever reached, so
  they must be configured to match. Check the specific proxy's documentation.
- **Failing early is cheaper.** A client sending a `Content-Length` over the limit could be
  rejected before reading the body. Right now the 413 is only sent after the limit is reached.

---

## 2. Count frames while streaming (no temp file) on `/file-upload`

**Where:** `src/mp3/streamingCounter.ts`, `src/routes/fileUpload.ts`. The original temp-file
version is kept at `POST /file-upload-v1` (`src/routes/fileUploadV1.ts`, `src/mp3/frameCounter.ts`).

### What changed
- **v1:** stream the upload to a temp file, then parse it with random-access reads.
- **Current:** `Mp3FrameStreamCounter` is fed each chunk as it arrives. After reading a frame
  header it knows the frame's length, so it just counts down the remaining bytes; nothing is stored.

### Why
- No disk use, no temp-file cleanup, no disk-exhaustion risk.
- Faster: no write-then-read round trip (150 MB synthetic file: about 0.09 s vs 0.17 s locally).
- Memory is constant: the only bytes kept are a split header (at most 9), the first ~40 bytes of
  the first frame (to spot a Xing tag), and the last 128 bytes (held back so a trailing ID3v1
  tag can be ignored once the stream ends).

### Trade-offs
- More intricate code: headers can straddle chunk boundaries. This is covered by tests that
  feed the same data in many chunk sizes (down to 1 byte) and require the same answer.
- Both versions share `src/mp3/header.ts` and `src/mp3/tags.ts`, so they make identical
  decisions. The tests check v1 and the streaming counter agree on the real sample, and the
  endpoint tests run against both paths.
- Not done: rejecting a non-MP3 early. Like v1, it scans the whole body for a first frame, so a
  junk upload is read to the end before the 400. An early cut-off would make results differ from
  v1 for files with a long junk prefix, so it's left as a possible next step.

### Why keep v1
As a fallback and as a reference to compare against while iterating on the streaming parser.

---

## 3. Require `Content-Length` on `/file-upload`; reject oversize early, keep streaming cutoff as fallback

**Where:** the `onRequest` hook in `src/routes/fileUpload.ts`. `/file-upload-v1` is left as it was.

### What it does
1. **No `Content-Length`** (e.g. chunked transfer encoding): `411 Length Required`.
2. **`Content-Length` over the limit:** `413` before any of the body is read. The response also
   sets `Connection: close`, so we don't keep reading and discarding a huge body just to reuse
   the socket.
3. **Otherwise** the upload streams as before, and the multipart plugin still cuts the file off at
   `MAX_UPLOAD_MB` (the fallback), giving a `413` if it was exceeded.

### Why
- An oversize upload is rejected in about a millisecond instead of after reading 200 MB.
- It shortens how long a bad request can hold a connection open (see decision 1).

### Details and trade-offs
- **Content-Length is the whole body, not the file.** It includes multipart boundaries and part
  headers (a few hundred bytes), so the early check allows `MULTIPART_OVERHEAD_ALLOWANCE`
  (8 KiB) of slack. Otherwise a file just under the limit would be wrongly rejected.
- **So the fallback still matters.** A file between `MAX_UPLOAD_MB` and `MAX_UPLOAD_MB + 8 KiB`
  passes the early check, and only the streaming cutoff catches it. (A client cannot simply lie
  with a small `Content-Length`: Node's HTTP parser ends the body at the declared length.)
- **Chunked uploads are no longer accepted** on this endpoint. Almost all file-upload clients
  send a length, but a streaming client that does not know the size upfront must buffer or use v1.
- **It does not fix the timeout gap.** A client can still declare 150 MB and then send it very
  slowly, so `requestTimeout` / `connectionTimeout` are still worth setting.

---

<!-- Add further decisions below, using the same shape: What / Why / Trade-offs. -->
