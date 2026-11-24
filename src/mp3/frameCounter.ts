import type { FileHandle } from 'node:fs/promises';
import { InvalidMp3Error } from './errors.js';
import { HEADER_SIZE, parseFrameHeader, type FrameHeader } from './header.js';

/** Random-access byte source, so the parser never needs the whole file in memory. */
export interface ByteSource {
  size: number;
  /** Reads up to `length` bytes starting at `position` (fewer at end of data). */
  read(position: number, length: number): Promise<Uint8Array>;
}

const ID3V2_HEADER_SIZE = 10;
const ID3V1_SIZE = 128;
const CHUNK_SIZE = 64 * 1024;

/** MPEG-1 side info is 32 bytes (stereo) or 17 bytes (mono), after the header. */
const SIDE_INFO_STEREO = 32;
const SIDE_INFO_MONO = 17;
const METADATA_TAGS = ['Xing', 'Info', 'VBRI'];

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
  const head = await reader.read(0, ID3V2_HEADER_SIZE);
  const isId3 =
    head.length === ID3V2_HEADER_SIZE &&
    head[0] === 0x49 &&
    head[1] === 0x44 &&
    head[2] === 0x33; // "ID3"
  if (!isId3) return 0;

  // Size is 4 "syncsafe" bytes: 7 usable bits each, high bit always 0.
  const sizeBytes = [head[6], head[7], head[8], head[9]] as number[];
  const tagBody = sizeBytes.reduce((acc, b) => (acc << 7) | (b & 0x7f), 0);
  const hasFooter = ((head[5] ?? 0) & 0x10) !== 0;
  return ID3V2_HEADER_SIZE + tagBody + (hasFooter ? 10 : 0);
}

/** End of audio data: excludes a trailing 128-byte ID3v1 tag ("TAG...") if present. */
async function audioEnd(reader: WindowedReader, size: number): Promise<number> {
  if (size < ID3V1_SIZE) return size;
  const tail = await reader.read(size - ID3V1_SIZE, 3);
  const hasId3v1 = tail[0] === 0x54 && tail[1] === 0x41 && tail[2] === 0x47; // "TAG"
  return hasId3v1 ? size - ID3V1_SIZE : size;
}

/**
 * Encoders often put a Xing/Info (or VBRI) frame first. It looks like a normal
 * frame but carries no audio, and tools like mediainfo don't count it.
 */
async function isMetadataFrame(
  reader: WindowedReader,
  position: number,
  header: FrameHeader,
): Promise<boolean> {
  const sideInfo = header.isMono ? SIDE_INFO_MONO : SIDE_INFO_STEREO;
  // Xing/Info follow the side info; VBRI always sits 32 bytes after the header.
  const offsets = [HEADER_SIZE + sideInfo, HEADER_SIZE + SIDE_INFO_STEREO];
  for (const offset of offsets) {
    const bytes = await reader.read(position + offset, 4);
    if (METADATA_TAGS.includes(Buffer.from(bytes).toString('latin1'))) {
      return true;
    }
  }
  return false;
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
