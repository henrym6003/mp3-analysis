/**
 * Pure helpers for the non-audio data around and inside an MP3: ID3 tags and
 * the Xing/Info/VBRI metadata frame. Shared by the file-based (v1) and the
 * streaming counters so both make identical decisions.
 */
import { HEADER_SIZE, type FrameHeader } from './header.js';

export const ID3V2_HEADER_SIZE = 10;
export const ID3V1_SIZE = 128;

/** MPEG-1 side info is 32 bytes (stereo) or 17 bytes (mono), after the header. */
const SIDE_INFO_STEREO = 32;
const SIDE_INFO_MONO = 17;
const METADATA_TAGS = ['Xing', 'Info', 'VBRI'];

/** How many bytes from the start of a frame are needed to spot a metadata tag. */
export const METADATA_PROBE_LENGTH = HEADER_SIZE + SIDE_INFO_STEREO + 4;

/**
 * Total size in bytes of a leading ID3v2 tag, given at least its first 10
 * bytes. Returns 0 if the bytes are not an ID3v2 header.
 */
export function parseId3v2TagSize(head: Uint8Array): number {
  const isId3 =
    head.length >= ID3V2_HEADER_SIZE &&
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

/** True if the bytes start with an ID3v1 marker ("TAG"). */
export function isId3v1Tag(bytes: Uint8Array): boolean {
  return bytes[0] === 0x54 && bytes[1] === 0x41 && bytes[2] === 0x47;
}

/**
 * Encoders often put a Xing/Info (or VBRI) frame first. It looks like a normal
 * frame but carries no audio, and tools like mediainfo don't count it.
 * `frame` must start at the frame's header and hold at least
 * METADATA_PROBE_LENGTH bytes (fewer simply means "not found").
 */
export function containsMetadataTag(
  frame: Uint8Array,
  header: FrameHeader,
): boolean {
  const sideInfo = header.isMono ? SIDE_INFO_MONO : SIDE_INFO_STEREO;
  // Xing/Info follow the side info; VBRI always sits 32 bytes after the header.
  const offsets = [HEADER_SIZE + sideInfo, HEADER_SIZE + SIDE_INFO_STEREO];
  return offsets.some((offset) =>
    METADATA_TAGS.includes(
      Buffer.from(frame.subarray(offset, offset + 4)).toString('latin1'),
    ),
  );
}
