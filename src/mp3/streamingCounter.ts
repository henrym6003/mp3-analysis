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
 * Counts MPEG-1 Layer III frames incrementally as bytes arrive, so nothing is
 * written to disk and memory use is constant whatever the file size.
 *
 * Usage: `push()` every chunk in order, then `finish()` for the count.
 * It makes the same decisions as the file-based `countFrames` (same ID3,
 * Xing, re-sync and truncated-frame rules), and gives the same answer however
 * the bytes are split into chunks.
 *
 * How it works: after reading a frame header it knows the frame's length, so it
 * just counts down the remaining bytes ("skip") without storing them. The only
 * bytes kept are small: a partial header split across chunks (<= 9 bytes), the
 * first ~40 bytes of the first frame (to spot a Xing tag), and the last 128
 * bytes seen (held back until the end so a trailing ID3v1 tag can be ignored).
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
  private skippedMetadata = false;
  private frameIsMetadata = false;
  private probe: Buffer | undefined; // start of the first frame, for Xing detection
  private probeHeader: FrameHeader | undefined;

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

  /** Ends the stream and returns the frame count. Throws if no frames were found. */
  finish(): number {
    if (this.finished) throw new Error('finish() called twice');
    this.finished = true;

    const hasId3v1 = this.tail.length === ID3V1_SIZE && isId3v1Tag(this.tail);
    if (!hasId3v1) this.consume(this.tail);

    if (!this.started && this.carry.length > 0) {
      // Fewer than 10 bytes arrived in total: no ID3v2 header is possible.
      const leftover = this.carry;
      this.carry = EMPTY;
      this.started = true;
      this.consume(leftover);
    }

    if (this.frames === 0) {
      throw new InvalidMp3Error('No MPEG-1 Layer III frames found in file');
    }
    return this.frames;
  }

  private consume(input: Buffer): void {
    let data = input;
    let i = 0;
    if (this.carry.length > 0) {
      data = Buffer.concat([this.carry, input]);
      this.carry = EMPTY;
    }

    if (!this.started) {
      if (data.length < ID3V2_HEADER_SIZE) {
        this.carry = Buffer.from(data);
        return;
      }
      this.started = true;
      const tagSize = parseId3v2TagSize(data);
      if (tagSize > 0) {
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
        i += 1; // not a frame here: re-sync
        continue;
      }
      this.startFrame(data.subarray(i, i + HEADER_SIZE), header);
      i += HEADER_SIZE;
    }
  }

  private startFrame(headerBytes: Buffer, header: FrameHeader): void {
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
