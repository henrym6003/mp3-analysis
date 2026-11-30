import { InvalidMp3Error } from './errors.js';
import { HEADER_SIZE, parseFrameHeader, type FrameHeader } from './header.js';
import {
  ID3V1_SIZE,
  ID3V2_HEADER_SIZE,
  METADATA_PROBE_LENGTH,
  containsMetadataTag,
  isId3v1Tag,
  parseId3v2TagSize,
} from './tags.js';

const EMPTY = Buffer.alloc(0);

/**
 * How many headers after a candidate must line up before it is trusted while
 * searching. One is not enough: MP3 bitstreams contain MPEG-1-looking headers
 * far more often than random data does (one MPEG-2 test file contained a
 * chance chain of two). With two, a chance match is vanishingly unlikely.
 */
const CHAIN_CONFIRMATIONS = 2;
/** Things worth noticing about a file that was still counted successfully. */
export type Mp3Anomaly =
  | 'LEADING_JUNK' // bytes before the first frame (after any ID3v2 tag)
  | 'RESYNC' // lost sync mid-file and skipped bytes to find the next frame
  | 'TRAILING_JUNK' // bytes after the last complete frame
  | 'TRUNCATED_FINAL_FRAME'; // the file ends part-way through a frame

export interface Mp3Diagnostics {
  anomalies: Mp3Anomaly[];
  id3v2Bytes: number;
  id3v1Present: boolean;
  metadataFrameSkipped: boolean;
  leadingJunkBytes: number;
  resyncCount: number;
  resyncSkippedBytes: number;
  trailingJunkBytes: number;
  truncatedFinalFrameBytes: number;
}

/**
 * Counts MPEG-1 Layer III frames incrementally as bytes arrive, so nothing is
 * written to disk and memory use is constant whatever the file size.
 *
 * Usage: `push()` every chunk in order, then `finish()` for the count.
 * It gives the same answer however the bytes are split into chunks.
 *
 * How it works: after reading a frame header it knows the frame's length, so it
 * just counts down the remaining bytes ("skip") without storing them. The only
 * bytes kept are small: a partial header or frames being confirmed (see below,
 * at most ~3 KB), the first ~40 bytes of the first frame (to spot a Xing
 * tag), and the last 128 bytes seen (held back until the end so a trailing
 * ID3v1 tag can be ignored).
 *
 * Trusting a frame: random data contains header-like byte sequences by chance
 * (about one per 50 KB), so a header found while *searching* (at the start of
 * the audio, or after losing sync) only counts once the next two headers line
 * up exactly where each frame says it ends. Real MP3 frames chain; chance
 * matches almost never do. Once a chain is confirmed, each following header is simply
 * expected at the end of the previous frame ("locked").
 */
export class Mp3FrameStreamCounter {
  private frames = 0;
  private bytes = 0;
  private finished = false;

  /** Last <= 128 bytes received; only fed to the parser once more data follows. */
  private tail: Buffer = EMPTY;

  // Parser state
  private started = false; // has the optional leading ID3v2 header been handled?
  private carry: Buffer = EMPTY; // partial ID3v2 header / frame header across chunks
  private skip = 0; // bytes still to skip (ID3v2 body, or the rest of a frame)
  private frameActive = false; // is `skip` the remainder of an audio frame?
  private locked = false; // inside a confirmed chain: the next header is expected right here
  private skippedMetadata = false;
  private frameIsMetadata = false;
  private probe: Buffer | undefined; // start of the first frame, for Xing detection
  private probeHeader: FrameHeader | undefined;

  // Diagnostics (observations only; they never change the count)
  private pendingJunk = 0; // bytes skipped since the last frame ended
  private anyFrameStarted = false;
  private currentFrameLength = 0;
  private id3v2Bytes = 0;
  private id3v1Present = false;
  private leadingJunkBytes = 0;
  private resyncCount = 0;
  private resyncSkippedBytes = 0;
  private trailingJunkBytes = 0;
  private truncatedFinalFrameBytes = 0;

  push(chunk: Uint8Array): void {
    if (this.finished) throw new Error('push() called after finish()');
    const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
    this.bytes += data.length;

    // Hold back the last 128 bytes; everything before them is safe to parse.
    if (data.length >= ID3V1_SIZE) {
      this.consume(this.tail);
      this.consume(data.subarray(0, data.length - ID3V1_SIZE));
      this.tail = Buffer.from(data.subarray(data.length - ID3V1_SIZE));
      return;
    }
    const combined = Buffer.concat([this.tail, data]);
    if (combined.length > ID3V1_SIZE) {
      this.consume(combined.subarray(0, combined.length - ID3V1_SIZE));
      this.tail = Buffer.from(combined.subarray(combined.length - ID3V1_SIZE));
    } else {
      this.tail = combined;
    }
  }

  /** Total bytes pushed so far (the file size once the stream has ended). */
  get bytesReceived(): number {
    return this.bytes;
  }

  /** What was noticed while parsing. Complete once `finish()` has been called. */
  get diagnostics(): Mp3Diagnostics {
    const anomalies: Mp3Anomaly[] = [];
    if (this.leadingJunkBytes > 0) anomalies.push('LEADING_JUNK');
    if (this.resyncCount > 0) anomalies.push('RESYNC');
    if (this.trailingJunkBytes > 0) anomalies.push('TRAILING_JUNK');
    if (this.truncatedFinalFrameBytes > 0) {
      anomalies.push('TRUNCATED_FINAL_FRAME');
    }
    return {
      anomalies,
      id3v2Bytes: this.id3v2Bytes,
      id3v1Present: this.id3v1Present,
      metadataFrameSkipped: this.skippedMetadata,
      leadingJunkBytes: this.leadingJunkBytes,
      resyncCount: this.resyncCount,
      resyncSkippedBytes: this.resyncSkippedBytes,
      trailingJunkBytes: this.trailingJunkBytes,
      truncatedFinalFrameBytes: this.truncatedFinalFrameBytes,
    };
  }

  /** Ends the stream and returns the frame count. Throws if no frames were found. */
  finish(): number {
    if (this.finished) throw new Error('finish() called twice');
    this.finished = true;

    // The held-back tail is the last data there will be, so the final pass
    // can treat "no more bytes" as the end of the file.
    const hasId3v1 = this.tail.length === ID3V1_SIZE && isId3v1Tag(this.tail);
    this.consume(hasId3v1 ? EMPTY : this.tail, true);

    this.id3v1Present = hasId3v1;
    this.finalizeDiagnostics(); // before the throw, so a rejected file is still described

    if (this.frames === 0) {
      throw new InvalidMp3Error('No MPEG-1 Layer III frames found in file');
    }
    return this.frames;
  }

  /** `atEnd` is true only for the final call: no more bytes will follow `input`. */
  private consume(input: Buffer, atEnd = false): void {
    let data = input;
    let i = 0;
    if (this.carry.length > 0) {
      data = Buffer.concat([this.carry, input]);
      this.carry = EMPTY;
    }

    if (!this.started) {
      if (data.length < ID3V2_HEADER_SIZE && !atEnd) {
        this.carry = Buffer.from(data); // not enough yet to tell if there is an ID3v2 tag
        return;
      }
      this.started = true; // (fewer than 10 bytes in total: no ID3v2 tag is possible)
      const tagSize = parseId3v2TagSize(data);
      if (tagSize > 0) {
        this.id3v2Bytes = tagSize;
        i = ID3V2_HEADER_SIZE;
        this.skip = tagSize - ID3V2_HEADER_SIZE;
      }
    }

    while (i < data.length) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, data.length - i);
        this.addToProbe(data.subarray(i, i + n));
        this.skip -= n;
        i += n;
        if (this.skip === 0) this.completeFrame();
        continue;
      }

      if (data.length - i < HEADER_SIZE) {
        this.carry = Buffer.from(data.subarray(i)); // header continues next chunk
        return;
      }
      const header = parseFrameHeader(data, i);
      if (!header) {
        this.locked = false; // the chain is broken (or we never had one)
        this.pendingJunk += 1;
        i += 1; // not a frame here: re-sync
        continue;
      }
      if (!this.locked) {
        const verdict = this.verifyChain(data, i, header, atEnd);
        if (verdict === 'need-more') {
          this.carry = Buffer.from(data.subarray(i)); // judge it when more bytes arrive
          return;
        }
        if (verdict === 'reject') {
          this.pendingJunk += 1;
          i += 1; // header-like bytes that are not followed by a frame: junk
          continue;
        }
      }
      this.locked = true;
      this.startFrame(data.subarray(i, i + HEADER_SIZE), header);
      i += HEADER_SIZE;
    }
  }

  /**
   * Decides whether a header found while searching is a real frame: the next
   * CHAIN_CONFIRMATIONS headers must be valid too, each exactly where the
   * previous frame ends. If the file ends before the chain is complete it is
   * accepted when it ends cleanly (at the end of a frame, or within 3 bytes of
   * it), so very short files still count. A frame that would run past the end
   * of the file cannot be confirmed and is rejected.
   */
  private verifyChain(
    data: Buffer,
    position: number,
    header: FrameHeader,
    atEnd: boolean,
  ): 'accept' | 'reject' | 'need-more' {
    let next = position + header.frameLength;
    for (let confirmed = 0; confirmed < CHAIN_CONFIRMATIONS; confirmed++) {
      if (next + HEADER_SIZE > data.length) {
        if (!atEnd) return 'need-more';
        return next <= data.length ? 'accept' : 'reject';
      }
      const following = parseFrameHeader(data, next);
      if (!following) return 'reject';
      next += following.frameLength;
    }
    return 'accept';
  }

  private startFrame(headerBytes: Buffer, header: FrameHeader): void {
    if (this.pendingJunk > 0) {
      if (this.anyFrameStarted) {
        this.resyncCount += 1;
        this.resyncSkippedBytes += this.pendingJunk;
      } else {
        this.leadingJunkBytes += this.pendingJunk;
      }
      this.pendingJunk = 0;
    }
    this.anyFrameStarted = true;
    this.currentFrameLength = header.frameLength;

    this.frameActive = true;
    this.frameIsMetadata = false;
    this.skip = header.frameLength - HEADER_SIZE;

    // Only the first frame can be a Xing/Info metadata frame.
    const isFirstFrame = this.frames === 0 && !this.skippedMetadata;
    this.probe = isFirstFrame ? Buffer.from(headerBytes) : undefined;
    this.probeHeader = isFirstFrame ? header : undefined;
  }

  private addToProbe(bytes: Buffer): void {
    if (!this.probe || !this.probeHeader) return;
    const needed = METADATA_PROBE_LENGTH - this.probe.length;
    this.probe = Buffer.concat([this.probe, bytes.subarray(0, needed)]);
    if (this.probe.length >= METADATA_PROBE_LENGTH) {
      this.frameIsMetadata = containsMetadataTag(this.probe, this.probeHeader);
      this.probe = undefined;
      this.probeHeader = undefined;
    }
  }

  /** Called once at the end of the stream to classify whatever is left over. */
  private finalizeDiagnostics(): void {
    const unparsed = this.pendingJunk + this.carry.length;
    if (this.anyFrameStarted) {
      this.trailingJunkBytes = unparsed;
    } else {
      this.leadingJunkBytes += unparsed; // no frame was ever found
    }
    this.pendingJunk = 0;

    if (this.frameActive) {
      this.truncatedFinalFrameBytes = this.currentFrameLength - this.skip;
    }
  }

  /** A frame only counts once all of its bytes have arrived (truncated ones never do). */
  private completeFrame(): void {
    if (!this.frameActive) return; // finished skipping an ID3v2 tag, not a frame
    this.frameActive = false;
    if (this.frameIsMetadata) {
      this.skippedMetadata = true;
    } else {
      this.frames += 1;
    }
  }
}
