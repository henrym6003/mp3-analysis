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
- No cap on concurrent uploads. On v1 that also means temp disk of up to (uploads x 200 MB).

---

## 2. Count frames while streaming, no temp file

**Decision:** `/file-upload` counts frames as chunks arrive (`src/mp3/streamingCounter.ts`). The original temp-file version stays at `/file-upload-v1` for comparison and as a fallback.

**Why:**

- No disk use, no cleanup, no disk-exhaustion risk.
- Faster: no write-then-read round trip (150 MB test file: ~0.09 s vs ~0.17 s).
- Constant memory. It keeps only a split header (up to 9 bytes), the first ~40 bytes of the first frame (to spot a Xing tag), and the last 128 bytes (held back so a trailing ID3v1 tag can be ignored).

**How:** after each frame header it knows the frame length, so it counts down the remaining bytes without storing them.

**Trade-offs:**

- Trickier code: headers can straddle chunk boundaries. Tests feed identical data in many chunk sizes (down to 1 byte) and require the same answer.
- Both versions share `header.ts` and `tags.ts`, and tests check they agree on the real sample. Endpoint tests run against both paths.
- Not done: rejecting a non-MP3 early. Like v1, it reads the whole body before returning 400. An early cutoff would change results for files with a long junk prefix.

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
- Chunked uploads are no longer accepted on this endpoint (v1 has no such check).
- It doesn't fix the timeout gap: a client can declare 150 MB and send it very slowly.

---

<!-- Add further decisions below: Decision / Why / Trade-offs. -->
