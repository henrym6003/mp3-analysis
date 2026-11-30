# Key Decisions

Each entry: what we chose, why, and what it costs.

---

## 1. `MAX_UPLOAD_MB` defaults to 200 MB

**Decision:** cap uploads at 200 MB (`MAX_UPLOAD_MB` env var, default 200). Over the cap gives `413 { "error": "File is too large" }`.

**Why 200:** a judgement call, not a measured number.

- Real MP3s are small (the sample is 1.4 MB). 200 MB is about 3.5 hours at 128 kbps or 80 minutes at 320 kbps, enough for DJ mixes, podcasts and audiobook chapters.
- It bounds the cost of any single request. Memory isn't the concern (uploads stream, see decision 2); time and open connections are.
- If real traffic never exceeds ~50 MB, a lower cap is safer.

**Link to timeouts:** a bigger cap means a connection may legitimately stay open longer.

| Client upload speed | Time to send 200 MB |
| ------------------- | ------------------- |
| 100 Mbps            | ~16 seconds         |
| 10 Mbps             | ~2.7 minutes        |
| 1 Mbps              | ~27 minutes         |

Current server timeouts (checked on Fastify 5 / Node 24):

| Setting             | Value       | Meaning                                                 |
| ------------------- | ----------- | ------------------------------------------------------- |
| `requestTimeout`    | 0 (off)     | Fastify overrides Node's 300 s default; no total limit. |
| `connectionTimeout` | 0 (off)     | No inactivity timeout on sockets.                       |
| `keepAliveTimeout`  | 72 s        | Idle connections between requests close after 72 s.     |
| `headersTimeout`    | 60 s (Node) | Headers must arrive within 60 s.                        |

**Timeouts (implemented):** Fastify's own defaults (`requestTimeout` 0, `connectionTimeout` 0) let a stalled or very slow client hold a connection open forever; the cap limits bytes, not time. `src/app.ts` now sets:

| Setting             | Value | Effect                                                                  |
| ------------------- | ----- | ----------------------------------------------------------------------- |
| `connectionTimeout` | 60 s  | Drops a connection that sends no bytes for 60 s (stalled uploads).      |
| `requestTimeout`    | 5 min | Ceiling for a whole request. 200 MB at 10 Mbps takes about 2.7 minutes. |

Both can be overridden through `buildApp` options. If the cap is raised, raise `requestTimeout` with it, or honest slow clients fail mid-upload. A test checks that a stalled upload is dropped (`tests/timeouts.test.ts`); `requestTimeout` is configuration only, because Node checks it on a 30 s interval.

**Validation:** `MAX_UPLOAD_MB` is checked at startup (`src/config.ts`). A non-numeric value used to make every upload fail with a 500; zero or negative values rejected everything. Now the server exits with a clear message.

**Trade-offs / known gaps:**

- A reverse proxy or load balancer has its own body-size and idle limits (e.g. nginx `client_max_body_size` defaults to 1 MB, many load balancers idle out at ~60 s) and must be configured to match.
- No cap on concurrent uploads, so many large uploads at once means many open connections.

---

## 2. Count frames while streaming, no temp file

**Decision:** `/file-upload` counts frames as chunks arrive (`src/mp3/streamingCounter.ts`) instead of saving the upload to a temp file and parsing that.

**Why:**

- No disk use, no cleanup, no disk-exhaustion risk.
- Faster: no write-then-read round trip (150 MB test file: ~0.09 s vs ~0.17 s when written to a temp file first).
- Constant memory. It keeps only a partial header or a frame being confirmed (up to ~1.5 KB), the first ~40 bytes of the first frame (to spot a Xing tag), and the last 128 bytes (held back so a trailing ID3v1 tag can be ignored).

**How:** after each frame header it knows the frame length, so it counts down the remaining bytes without storing them.

**Trade-offs:**

- Trickier code: headers can straddle chunk boundaries. Tests feed identical data in many chunk sizes (down to 1 byte) and require the same answer.
- The real sample is counted at several chunk sizes (6089 each time, matching its Xing header and macOS `afinfo`), and the same data gives the same count and diagnostics at 13 different chunk sizes.
- Not done: rejecting a non-MP3 early. It reads the whole body before returning 400. An early cutoff would change results for files with a long junk prefix.

---

## 3. Require `Content-Length` on `/file-upload`

**Decision:** in an `onRequest` hook (`src/routes/fileUpload.ts`):

1. No `Content-Length` (e.g. chunked) gives `411`.
2. `Content-Length` over the cap gives `413` before reading any body, with `Connection: close` so we don't read and discard the rest.
3. Otherwise stream as normal; the multipart plugin still cuts off at the cap as a fallback.

**Why:** an oversize upload is rejected in about a millisecond instead of after reading 200 MB, and a bad request holds a connection for less time.

**Trade-offs:**

- `Content-Length` counts the whole multipart body, not just the file. The early check allows 8 KiB of slack (`MULTIPART_OVERHEAD_ALLOWANCE`) so a file just under the cap isn't wrongly rejected.
- That's why the fallback still matters: a file up to 8 KiB over the cap passes the early check and is caught only while streaming. A client can't lie with a small length, since Node ends the body at the declared length.
- Chunked uploads (no `Content-Length`) are rejected with a 411.
- It doesn't fix the timeout gap: a client can declare 150 MB and send it very slowly.

---

## 4. Give every outcome a stable error code, and log what we notice

**Decision:**

- `src/errors.ts` holds one table of error codes (`NOT_MP3`, `FILE_TOO_LARGE`, ...) and one function, `classifyError`, that turns anything thrown into a code. The central error handler in `src/app.ts` uses it.
- The JSON response is `{ "error": "<safe message>", "code": "<CODE>" }`. The code is also logged as `errorCode` on the `request completed` line.
- Anything we don't recognise becomes `UNEXPECTED` (500): the client gets a generic message, and a separate `request failed` line logs the real error, stack and request context. Unrecognised 4xx errors become `CLIENT_ERROR`, which keeps the original code in the log.
- The streaming counter records what it noticed about a file (junk skipped, re-syncs, a truncated last frame) and the `request completed` line includes it as `res.mp3`. It is logged at `warn` for likely damage (`RESYNC`, `TRUNCATED_FINAL_FRAME`) and `info` for common, benign junk at the start or end.
- A last-resort handler in `src/server.ts` logs an unhandled rejection or uncaught exception at `fatal`, then exits.

**Why:** before this, a 4xx was logged only as a status, every unknown failure was the same generic 500, and a damaged file that still counted returned 200 with no trace. Probing found a real case: a malformed multipart body was a 500 and logged as a server fault, though it is a client mistake. Codes make failures countable and filterable; the table makes the next fix a small, local change.

**Trade-offs:**

- Error responses gain a `code` field (additive; the `error` text is unchanged).
- A damaged file is still a `200`. The anomalies are observations in the log, not a rejection. Whether to reject or warn the client (for example a `warnings` field, or a `422` above some amount of skipped data) is a product decision that is not made yet.
- A client that disconnects gets no `request completed` line (Fastify doesn't emit one without a response); the `request failed` line with `CLIENT_ABORTED` covers it.
- Which anomalies are `warn` vs `info` is a guess until real traffic shows what is normal (for example zero padding at the end of a file). It lives in `completedLevel` in `src/app.ts`.

### Iterating on `UNEXPECTED` errors (production and UAT)

`UNEXPECTED` means "we have not seen or understood this yet". It is not a permanent bucket: each one is a prompt to learn something and move it out. The same applies to `CLIENT_ERROR` (an unrecognised 4xx). The response stays generic on purpose, so the detail never leaks to a client; the detail is in the log.

**The loop:**

1. **Find them.** Query the logs for `errorCode == "UNEXPECTED"` (or `level >= 50`; examples are in the README "Logs" section). In UAT, review after every test round. In production, alert on any occurrence or a rise in the rate, and review the distinct causes regularly (weekly to start).
2. **Group by cause.** Use the `cause` on the `request failed` line (`name`, original `code`, `message`) and the top frame of the stack. Many requests are usually one cause.
3. **Decide what each cause is,** and act on that:
   - _The client's fault_ (bad input, a broken body, a disconnect): classify it as a 4xx so it stops being `UNEXPECTED`. See "Adding handling" below.
   - _Our bug:_ fix it and add a regression test. Leave it as `UNEXPECTED` until fixed; don't reclassify it to quiet the alert.
   - _Environment or transient_ (disk, memory, a proxy or load balancer): keep it a 5xx. If clients should retry, give it its own code (for example a `503`) and alert on it separately.
   - _Can't tell:_ add more context to the `request failed` line in the next release (new fields on the log call in the error handler), then watch for it again.
4. **Record what you learned.** Add a line to the "Resolved cases" list below, so the history of what used to be `UNEXPECTED` is not lost.

**Adding handling for a new error** (three small edits):

1. Add the code to `ErrorCode` and a row to `ERROR_TABLE` in `src/errors.ts` (status, public message, log level, and whether it gets a detailed `request failed` line).
2. Add a rule to `classifyError` that recognises it. Match on the underlying error's `code` where there is one; third-party libraries that throw plain `Error`s (as the multipart parser does) can only be matched by message.
3. Add a test in `tests/errors.test.ts` using the **real** error shape copied from the log, and a row to the error table in `README.md`.

**Guard rails:**

- Don't widen a rule to swallow errors you don't understand (for example mapping everything unknown to `400` to silence an alert). `UNEXPECTED` being loud is the point.
- Never put an underlying error message in a response. Add it to the log instead.
- Logs contain URLs, sizes and error details, never file contents or file names.

**Resolved cases** (what used to be `UNEXPECTED`):

| Found   | Cause                                                                                             | Now                                   |
| ------- | ------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Probing | Multipart body with no boundary, cut off, or garbage: plain `Error` from the parser, returned 500 | `MALFORMED_MULTIPART` (400)           |
| Probing | Client disconnects mid-upload: `ECONNRESET` / `aborted`                                           | `CLIENT_ABORTED` (log only)           |
| Probing | Unknown route used Fastify's own `{ message, error, statusCode }` shape                           | `NOT_FOUND` (404) in the common shape |

---

## 5. Only trust a frame when the next one lines up

**Decision:** while searching for a frame (at the start of the audio, or after losing sync), a header only counts if the next **two** headers are valid too, each exactly where the previous frame ends. Once a chain is confirmed, each next header is expected exactly at the end of the previous frame, with no further checking. A frame that ends exactly at the end of the file (or within 3 bytes of it) is accepted; one that would run past the end of the file cannot be confirmed and is treated as junk.

**Why:** found by comparing with MediaInfo. A valid-looking header has odds of about 1 in 50,000 per byte position, so random or non-MP3 data contains one roughly every 50 KB. The old rule counted each as a frame, so 50 KB of random bytes could come back as a 200 with 2 frames where MediaInfo reports no audio, and by the same odds a 100 MB executable would be expected to produce around two thousand (estimated, not measured on the old code). Requiring the next header to line up drops the odds to roughly 1 in 2.5 billion per position for random data.

**Why two headers and not one:** testing with real files showed that MP3 bitstreams are not random. One real MPEG-2 file (about 560 KB) contained 129 MPEG-1-looking headers where random data would have about 11, and two of them lined up by chance 131 bytes apart, so it was counted as a 2-frame MP3. Requiring a third header rejects it. A 1200-byte slice of that file is kept as a regression fixture.

**Trade-offs:**

- A run of one or two frames surrounded by junk is no longer counted (for example two good frames between two damaged areas). Damage inside a real file has long runs of frames on either side, so this only costs a frame or two in rare cases, and the damage is still reported in the log (`RESYNC`).
- A file that is one or two frames followed by junk is now rejected as `NOT_MP3`. A file that is one or two frames and nothing else is still accepted (the end of the file counts as the end of the chain).
- The parser now holds up to about 3 KB (two frames plus a header) while confirming a candidate. Memory stays constant, and scanning is fast: 112 MB of non-MP3 data is rejected in about 0.3 s.
- Not checked: whether the two frames share a sample rate. That would cut chance matches further, but they are already rare enough.

---

## 6. Test with real, licensed files, and check them against MediaInfo

**Decision:** besides synthetic data, the tests use real MP3 files in `fixtures/`, and every expected frame count was confirmed with MediaInfo in full-parse mode (`mediainfo --ParseSpeed=1`). Only files whose licence allows redistribution are committed: the assessment sample and small slices of Creative Commons Attribution 3.0 music from Espressif's ESP-ADF audio samples (attribution in `fixtures/README.md`).

**Why:**

- Synthetic frames are all alike; real files vary (mono, 32 and 44.1 kHz, tags of different kinds, an Info frame or none) and, as the MPEG-2 case showed, real bitstreams contain header-like bytes far more often than random data. That case was only found by running real files.
- Counts checked against an independent tool are better evidence than counts produced by our own code.
- A mutation check confirmed the new tests fail with the previous, buggy rule.

**Trade-offs:**

- About 450 KB of binary fixtures are committed. Larger files were cut down to slices on exact frame boundaries, or cut mid-frame on purpose, so the expected values stay checkable.
- Files from other free sources (for example `ybrid/test-files`) matched MediaInfo on every MPEG-1 file but have no stated licence, so they were used locally only and are not committed.
- The synthetic frame generator was itself checked against MediaInfo, which reads those files as MPEG-1 Layer 3 and counts every frame. Because it builds silent frames, it can't exercise real audio data.
- MPEG-2/2.5 files are real, valid MP3s that MediaInfo counts but we reject; a test documents that scope.

---

<!-- Add further decisions below: Decision / Why / Trade-offs. -->
