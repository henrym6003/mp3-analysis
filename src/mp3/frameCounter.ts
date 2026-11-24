import type { FileHandle } from 'node:fs/promises';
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

/** Random-access byte source, so the parser never needs the whole file in memory. */
export interface ByteSource {
  size: number;
  /** Reads up to `length` bytes starting at `position` (fewer at end of data). */
  read(position: number, length: number): Promise<Uint8Array>;
}

const CHUNK_SIZE = 64 * 1024;

export function bufferSource(buffer: Uint8Array): ByteSource {
  return {
    size: buffer.length,
    read: async (position, length) =>
      buffer.subarray(position, position + length),
  };
}

export async function fileHandleSource(
  handle: FileHandle,
): Promise<ByteSource> {
  const { size } = await handle.stat();
  return {
    size,
    read: async (position, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead);
    },
  };
}

/**
 * Wraps a source with a sliding read window so that parsing many 4-byte
 * headers does not mean thousands of tiny disk reads.
 */
class WindowedReader {
  private windowStart = 0;
  private window: Uint8Array = new Uint8Array(0);

  constructor(private readonly source: ByteSource) {}

  async read(position: number, length: number): Promise<Uint8Array> {
    const end = position + length;
    const inWindow =
      position >= this.windowStart &&
      end <= this.windowStart + this.window.length;
    if (!inWindow) {
      this.window = await this.source.read(
        position,
        Math.max(length, CHUNK_SIZE),
      );
      this.windowStart = position;
    }
    const offset = position - this.windowStart;
    return this.window.subarray(offset, offset + length);
  }
}

/** Size in bytes of a leading ID3v2 tag (0 if there is none). */
async function id3v2TagSize(reader: WindowedReader): Promise<number> {
  return parseId3v2TagSize(await reader.read(0, ID3V2_HEADER_SIZE));
}

/** End of audio data: excludes a trailing 128-byte ID3v1 tag ("TAG...") if present. */
async function audioEnd(reader: WindowedReader, size: number): Promise<number> {
  if (size < ID3V1_SIZE) return size;
  const tail = await reader.read(size - ID3V1_SIZE, 3);
  return isId3v1Tag(tail) ? size - ID3V1_SIZE : size;
}

/** True if the frame at `position` is a Xing/Info/VBRI metadata frame (see tags.ts). */
async function isMetadataFrame(
  reader: WindowedReader,
  position: number,
  header: FrameHeader,
): Promise<boolean> {
  const bytes = await reader.read(position, METADATA_PROBE_LENGTH);
  return containsMetadataTag(bytes, header);
}

/**
 * Counts the MPEG-1 Layer III frames in a source.
 * Walks frame to frame using each header's computed length; if a header is
 * invalid it re-syncs byte by byte. A truncated final frame is not counted.
 */
export async function countFrames(source: ByteSource): Promise<number> {
  const reader = new WindowedReader(source);
  let position = await id3v2TagSize(reader);
  const end = await audioEnd(reader, source.size);
  let frames = 0;
  let skippedMetadata = false;

  while (position + HEADER_SIZE <= end) {
    const bytes = await reader.read(position, HEADER_SIZE);
    const header = parseFrameHeader(bytes);

    if (!header) {
      position += 1; // not a frame here: re-sync
      continue;
    }
    if (position + header.frameLength > end) break; // truncated last frame

    const isFirstFrame = frames === 0 && !skippedMetadata;
    if (isFirstFrame && (await isMetadataFrame(reader, position, header))) {
      skippedMetadata = true;
    } else {
      frames += 1;
    }
    position += header.frameLength;
  }

  if (frames === 0) {
    throw new InvalidMp3Error('No MPEG-1 Layer III frames found in file');
  }
  return frames;
}
