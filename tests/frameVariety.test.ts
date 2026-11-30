import { describe, expect, it } from 'vitest';
import { InvalidMp3Error } from '../src/mp3/errors.js';
import { CHUNK_SIZES, diagnose, streamCount } from './helpers/counting.js';
import { frameWith, type FrameSpec } from './helpers/mp3Fixtures.js';

/**
 * Synthetic frames with every MPEG-1 Layer III header combination. The sample
 * files only cover a few of these. The generator itself was checked against
 * MediaInfo (it reads these files as MPEG-1 Layer 3 and counts every frame).
 */

const repeat = (count: number, spec: FrameSpec = {}) =>
  Buffer.concat(Array.from({ length: count }, () => frameWith(spec)));

const BITRATES = [
  32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
] as const;
const SAMPLE_RATES = [44100, 48000, 32000] as const;

describe('every MPEG-1 Layer III header combination', () => {
  it('counts 5 frames for each bitrate x sample rate x channel mode x padding', () => {
    let combinations = 0;
    for (const bitrateKbps of BITRATES) {
      for (const sampleRate of SAMPLE_RATES) {
        for (const mono of [false, true]) {
          for (const padding of [false, true]) {
            const spec = { bitrateKbps, sampleRate, mono, padding };
            const label = JSON.stringify(spec);
            expect(streamCount(repeat(5, spec)), label).toBe(5);
            combinations++;
          }
        }
      }
    }
    expect(combinations).toBe(14 * 3 * 2 * 2);
  });

  it('gives the same answers at every chunk size for the largest and smallest frames', () => {
    for (const spec of [
      { bitrateKbps: 320, sampleRate: 32000, padding: true },
      { bitrateKbps: 32, sampleRate: 48000, mono: true },
    ] as const) {
      const data = repeat(8, spec);
      for (const chunkSize of CHUNK_SIZES) {
        expect(streamCount(data, chunkSize), `${chunkSize}`).toBe(8);
      }
    }
  });
});

describe('streams whose frames differ from one to the next', () => {
  it('counts a variable-bitrate stream (MediaInfo: 40, VBR)', () => {
    const bitrates = [32, 64, 128, 192, 256, 320, 96, 160] as const;
    const data = Buffer.concat(
      bitrates.flatMap((bitrateKbps) =>
        Array.from({ length: 5 }, () => frameWith({ bitrateKbps })),
      ),
    );
    expect(streamCount(data)).toBe(40);
    expect(diagnose(data).anomalies).toEqual([]);
  });

  it('counts the padding pattern real 44.1 kHz streams use (417- and 418-byte frames)', () => {
    // 128 kbps at 44.1 kHz is 417.96 bytes per frame, so encoders alternate lengths.
    const data = Buffer.concat(
      Array.from({ length: 50 }, (_, i) =>
        frameWith({ padding: i % 25 !== 0 }),
      ),
    );
    expect(streamCount(data)).toBe(50);
  });

  it('counts a stream that changes sample rate and channel mode (10 + 10 + 10)', () => {
    const data = Buffer.concat([
      repeat(10, { sampleRate: 44100 }),
      repeat(10, { sampleRate: 48000, mono: true }),
      repeat(10, { sampleRate: 32000, bitrateKbps: 96 }),
    ]);
    expect(streamCount(data)).toBe(30);
    expect(diagnose(data).anomalies).toEqual([]);
  });
});

describe('boundaries of the "next headers must line up" rule', () => {
  it('accepts runs of 1, 2 and 3 or more frames when the file simply ends', () => {
    for (const n of [1, 2, 3, 4, 10]) {
      expect(streamCount(repeat(n)), `${n} frames`).toBe(n);
    }
  });

  it('accepts a very short file whose last frame is cut off', () => {
    // frame, frame, then a header and half a frame: the cut-off frame is not counted
    const data = Buffer.concat([repeat(2), repeat(1).subarray(0, 200)]);
    expect(streamCount(data)).toBe(2);
  });

  it('rejects short runs of frames when junk follows, and keeps long runs', () => {
    const junk = Buffer.alloc(500, 0x11);
    expect(() => streamCount(Buffer.concat([repeat(1), junk]))).toThrow(
      InvalidMp3Error,
    );
    expect(() => streamCount(Buffer.concat([repeat(2), junk]))).toThrow(
      InvalidMp3Error,
    );
    expect(streamCount(Buffer.concat([repeat(3), junk]))).toBe(3);
  });

  it('finds a run of frames after leading junk, however the bytes are chunked', () => {
    const data = Buffer.concat([Buffer.alloc(900, 0x22), repeat(6)]);
    for (const chunkSize of CHUNK_SIZES) {
      expect(streamCount(data, chunkSize), `${chunkSize}`).toBe(6);
    }
  });
});
