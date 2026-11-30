/** Builders for tiny synthetic MP3 data shared by the tests. */

/** Index of each MPEG-1 Layer III bitrate (kbps) in the 4-bit header field. */
const BITRATE_INDEX: Record<number, number> = {
  32: 1,
  40: 2,
  48: 3,
  56: 4,
  64: 5,
  80: 6,
  96: 7,
  112: 8,
  128: 9,
  160: 10,
  192: 11,
  224: 12,
  256: 13,
  320: 14,
};
/** Index of each MPEG-1 sample rate (Hz) in the 2-bit header field. */
const SAMPLE_RATE_INDEX: Record<number, number> = {
  44100: 0,
  48000: 1,
  32000: 2,
};

export interface FrameSpec {
  bitrateKbps?: keyof typeof BITRATE_INDEX;
  sampleRate?: keyof typeof SAMPLE_RATE_INDEX;
  mono?: boolean;
  /** Sets the padding bit, making the frame one byte longer. */
  padding?: boolean;
}

/**
 * A silent MPEG-1 Layer III frame with the given header settings, padded with
 * zeros to the length the header implies. Defaults: 128 kbps, 44.1 kHz, stereo.
 */
export function frameWith({
  bitrateKbps = 128,
  sampleRate = 44100,
  mono = false,
  padding = false,
}: FrameSpec = {}): Buffer {
  const length =
    Math.floor((144 * bitrateKbps * 1000) / sampleRate) + (padding ? 1 : 0);
  const buffer = Buffer.alloc(length);
  buffer[0] = 0xff;
  buffer[1] = 0xfb; // sync, MPEG-1, Layer III, no CRC
  buffer[2] =
    (BITRATE_INDEX[bitrateKbps]! << 4) |
    (SAMPLE_RATE_INDEX[sampleRate]! << 2) |
    (padding ? 0b10 : 0);
  buffer[3] = mono ? 0xc0 : 0x00; // channel mode: 11 = mono
  return buffer;
}

/** A silent 128kbps/44.1kHz stereo frame: valid header + zero padding to 417 bytes. */
export function frame(): Buffer {
  return frameWith();
}

/** `count` identical frames back to back, as in a real file. */
export function frames(count: number): Buffer {
  return Buffer.concat(Array.from({ length: count }, () => frame()));
}

export function xingFrame(tag: 'Xing' | 'Info'): Buffer {
  const buffer = frame();
  buffer.write(tag, 4 + 32); // stereo: after 32 bytes of side info
  return buffer;
}

export function id3v2Tag(bodySize: number): Buffer {
  const tag = Buffer.alloc(10 + bodySize);
  tag.write('ID3');
  tag[3] = 3; // version 2.3
  // syncsafe size (only valid for bodySize < 128 here)
  tag[9] = bodySize & 0x7f;
  return tag;
}

export function id3v1Tag(): Buffer {
  const tag = Buffer.alloc(128);
  tag.write('TAG');
  return tag;
}
