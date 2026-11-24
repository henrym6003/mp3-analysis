/**
 * Decoding of a single MPEG-1 Layer III frame header.
 *
 * A header is 4 bytes:
 *   byte 0: 11111111                       sync (8 of 11 bits)
 *   byte 1: 111 VV LL P                    sync (3 bits), version, layer, protection
 *   byte 2: BBBB SS P x                    bitrate index, sample rate index, padding, private
 *   byte 3: channel mode etc. (not needed for counting)
 */

export const HEADER_SIZE = 4;

const MPEG_VERSION_1 = 0b11;
const LAYER_III = 0b01;

/** Bitrates in bits/second, indexed by the 4-bit bitrate field. 0 (free) and 15 (bad) are invalid. */
const BITRATES_V1_L3 = [
  undefined,
  32_000,
  40_000,
  48_000,
  56_000,
  64_000,
  80_000,
  96_000,
  112_000,
  128_000,
  160_000,
  192_000,
  224_000,
  256_000,
  320_000,
  undefined,
];

/** Sample rates in Hz, indexed by the 2-bit sample rate field. 3 is reserved. */
const SAMPLE_RATES_V1 = [44_100, 48_000, 32_000, undefined];

/** MPEG-1 Layer III frames always hold 1152 samples; 144 = 1152 / 8 bits per byte. */
const FRAME_LENGTH_COEFFICIENT = 144;

export interface FrameHeader {
  bitrate: number;
  sampleRate: number;
  padding: boolean;
  /** True for single-channel audio (affects where a Xing/Info tag sits). */
  isMono: boolean;
  /** Total frame size in bytes, including the 4-byte header. */
  frameLength: number;
}

/**
 * Parses a 4-byte header. Returns `undefined` if the bytes are not a valid
 * MPEG-1 Layer III header (so callers can treat it as "not a frame here").
 */
export function parseFrameHeader(
  bytes: Uint8Array,
  offset = 0,
): FrameHeader | undefined {
  const b0 = bytes[offset];
  const b1 = bytes[offset + 1];
  const b2 = bytes[offset + 2];
  const b3 = bytes[offset + 3];
  if (
    b0 === undefined ||
    b1 === undefined ||
    b2 === undefined ||
    b3 === undefined
  ) {
    return undefined;
  }

  const hasSync = b0 === 0xff && (b1 & 0xe0) === 0xe0;
  if (!hasSync) return undefined;

  const version = (b1 >> 3) & 0b11;
  const layer = (b1 >> 1) & 0b11;
  if (version !== MPEG_VERSION_1 || layer !== LAYER_III) return undefined;

  const bitrate = BITRATES_V1_L3[b2 >> 4];
  const sampleRate = SAMPLE_RATES_V1[(b2 >> 2) & 0b11];
  if (bitrate === undefined || sampleRate === undefined) return undefined;

  const padding = ((b2 >> 1) & 1) === 1;
  const frameLength =
    Math.floor((FRAME_LENGTH_COEFFICIENT * bitrate) / sampleRate) +
    (padding ? 1 : 0);

  const isMono = b3 >> 6 === 0b11;

  return { bitrate, sampleRate, padding, isMono, frameLength };
}
