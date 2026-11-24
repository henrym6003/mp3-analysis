import { describe, expect, it } from 'vitest';
import { parseFrameHeader } from '../src/mp3/header.js';

describe('parseFrameHeader', () => {
  it('decodes a 128kbps / 44.1kHz frame (417 bytes, no padding)', () => {
    const header = parseFrameHeader(Uint8Array.from([0xff, 0xfb, 0x90, 0x00]));
    expect(header).toEqual({
      bitrate: 128_000,
      sampleRate: 44_100,
      padding: false,
      isMono: false,
      frameLength: 417,
    });
  });

  it('adds one byte when the padding bit is set', () => {
    const header = parseFrameHeader(Uint8Array.from([0xff, 0xfb, 0x92, 0x00]));
    expect(header?.frameLength).toBe(418);
  });

  it.each([
    ['missing sync', [0x00, 0xfb, 0x90, 0x00]],
    ['MPEG-2', [0xff, 0xf3, 0x90, 0x00]],
    ['Layer II', [0xff, 0xfd, 0x90, 0x00]],
    ['free bitrate', [0xff, 0xfb, 0x00, 0x00]],
    ['bad bitrate', [0xff, 0xfb, 0xf0, 0x00]],
    ['reserved sample rate', [0xff, 0xfb, 0x9c, 0x00]],
    ['too short', [0xff, 0xfb]],
  ])('rejects %s', (_name, bytes) => {
    expect(parseFrameHeader(Uint8Array.from(bytes))).toBeUndefined();
  });
});
