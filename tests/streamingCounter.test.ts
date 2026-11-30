import { open, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { InvalidMp3Error } from '../src/mp3/errors.js';
import {
  bufferSource,
  countFrames,
  fileHandleSource,
} from '../src/mp3/frameCounter.js';
import { Mp3FrameStreamCounter } from '../src/mp3/streamingCounter.js';
import { frame, id3v1Tag, id3v2Tag, xingFrame } from './helpers/mp3Fixtures.js';

/** Feeds `data` to a fresh counter in chunks of `chunkSize` bytes. */
function streamCount(data: Buffer, chunkSize = data.length || 1): number {
  const counter = new Mp3FrameStreamCounter();
  for (let i = 0; i < data.length; i += chunkSize) {
    counter.push(data.subarray(i, i + chunkSize));
  }
  return counter.finish();
}

const CHUNK_SIZES = [1, 2, 3, 5, 10, 127, 128, 129, 416, 417, 418, 1000, 65536];

describe('Mp3FrameStreamCounter', () => {
  it('counts consecutive frames', () => {
    expect(streamCount(Buffer.concat([frame(), frame(), frame()]))).toBe(3);
  });

  it('skips a leading ID3v2 tag', () => {
    expect(streamCount(Buffer.concat([id3v2Tag(50), frame(), frame()]))).toBe(
      2,
    );
  });

  it('ignores a trailing ID3v1 tag', () => {
    expect(streamCount(Buffer.concat([frame(), frame(), id3v1Tag()]))).toBe(2);
  });

  it('does not count a truncated final frame', () => {
    const data = Buffer.concat([frame(), frame(), frame().subarray(0, 200)]);
    expect(streamCount(data)).toBe(2);
  });

  it('re-syncs past junk bytes between frames', () => {
    const data = Buffer.concat([frame(), Buffer.alloc(30, 0x11), frame()]);
    expect(streamCount(data)).toBe(2);
  });

  it.each(['Xing', 'Info'] as const)(
    'does not count a leading %s frame',
    (tag) => {
      expect(
        streamCount(Buffer.concat([xingFrame(tag), frame(), frame()])),
      ).toBe(2);
    },
  );

  it('throws InvalidMp3Error when there are no frames', () => {
    expect(() => streamCount(Buffer.from('definitely not an mp3'))).toThrow(
      InvalidMp3Error,
    );
    expect(() => new Mp3FrameStreamCounter().finish()).toThrow(InvalidMp3Error);
  });

  it('throws if used after finish()', () => {
    const counter = new Mp3FrameStreamCounter();
    counter.push(frame());
    counter.finish();
    expect(() => counter.push(frame())).toThrow();
    expect(() => counter.finish()).toThrow();
  });

  describe('gives the same answer however the bytes are chunked', () => {
    const everything = Buffer.concat([
      id3v2Tag(50),
      xingFrame('Info'),
      frame(),
      Buffer.alloc(7, 0x22), // junk to re-sync past
      frame(),
      frame(),
      id3v1Tag(),
    ]);

    it.each(CHUNK_SIZES)('chunk size %i', (chunkSize) => {
      expect(streamCount(everything, chunkSize)).toBe(3);
    });
  });

  describe('matches the file-based v1 counter on the real sample', () => {
    it('with the whole file at once and in awkward chunk sizes', async () => {
      const sample = await readFile('fixtures/sample.mp3');
      const handle = await open('fixtures/sample.mp3', 'r');
      let expected: number;
      try {
        expected = await countFrames(await fileHandleSource(handle));
      } finally {
        await handle.close();
      }

      expect(expected).toBe(6089);
      for (const chunkSize of [sample.length, 65536, 16384, 1000, 127, 13]) {
        expect(streamCount(sample, chunkSize), `chunk ${chunkSize}`).toBe(
          expected,
        );
      }
    });

    it('byte-at-a-time on a prefix of the file (incl. truncated last frame)', async () => {
      const prefix = (await readFile('fixtures/sample.mp3')).subarray(
        0,
        60_000,
      );
      const expected = await countFrames(bufferSource(prefix));
      expect(streamCount(prefix, 1)).toBe(expected);
    });
  });
});

describe('Mp3FrameStreamCounter diagnostics', () => {
  /** Runs the counter and returns its diagnostics (even if finish() throws). */
  function diagnose(data: Buffer, chunkSize = data.length || 1) {
    const counter = new Mp3FrameStreamCounter();
    for (let i = 0; i < data.length; i += chunkSize) {
      counter.push(data.subarray(i, i + chunkSize));
    }
    try {
      counter.finish();
    } catch {
      // diagnostics describe a rejected file too
    }
    return counter.diagnostics;
  }

  it('reports nothing for a clean file', () => {
    const d = diagnose(
      Buffer.concat([
        id3v2Tag(50),
        xingFrame('Info'),
        frame(),
        frame(),
        id3v1Tag(),
      ]),
    );
    expect(d.anomalies).toEqual([]);
    expect(d).toMatchObject({
      id3v2Bytes: 60,
      id3v1Present: true,
      metadataFrameSkipped: true,
    });
  });

  it('reports leading junk before the first frame (but not the ID3v2 tag)', () => {
    const d = diagnose(
      Buffer.concat([id3v2Tag(20), Buffer.alloc(7, 0x11), frame()]),
    );
    expect(d.anomalies).toEqual(['LEADING_JUNK']);
    expect(d.leadingJunkBytes).toBe(7);
  });

  it('reports a mid-file re-sync with the number of bytes skipped', () => {
    const d = diagnose(
      Buffer.concat([frame(), Buffer.alloc(30, 0x11), frame()]),
    );
    expect(d.anomalies).toEqual(['RESYNC']);
    expect(d).toMatchObject({ resyncCount: 1, resyncSkippedBytes: 30 });
  });

  it('reports trailing junk after the last frame', () => {
    const d = diagnose(
      Buffer.concat([frame(), frame(), Buffer.alloc(300, 0x11)]),
    );
    expect(d.anomalies).toEqual(['TRAILING_JUNK']);
    expect(d.trailingJunkBytes).toBe(300);
  });

  it('reports how much of a truncated final frame arrived', () => {
    const d = diagnose(Buffer.concat([frame(), frame().subarray(0, 200)]));
    expect(d.anomalies).toEqual(['TRUNCATED_FINAL_FRAME']);
    expect(d.truncatedFinalFrameBytes).toBe(200);
  });

  it('describes a file that was rejected as not an MP3', () => {
    const d = diagnose(Buffer.alloc(1000, 0x11));
    expect(d.anomalies).toEqual(['LEADING_JUNK']);
    expect(d.leadingJunkBytes).toBe(1000);
  });

  describe('gives the same diagnostics however the bytes are chunked', () => {
    const messy = Buffer.concat([
      id3v2Tag(50),
      Buffer.alloc(5, 0x22), // leading junk
      xingFrame('Xing'),
      frame(),
      Buffer.alloc(30, 0x11), // re-sync
      frame(),
      Buffer.alloc(9, 0x33), // trailing junk
      id3v1Tag(),
    ]);
    const expected = diagnose(messy);

    it('has the diagnostics we expect for the messy file', () => {
      expect(expected).toMatchObject({
        anomalies: ['LEADING_JUNK', 'RESYNC', 'TRAILING_JUNK'],
        leadingJunkBytes: 5,
        resyncCount: 1,
        resyncSkippedBytes: 30,
        trailingJunkBytes: 9,
        id3v1Present: true,
      });
    });

    it.each(CHUNK_SIZES)('chunk size %i', (chunkSize) => {
      expect(diagnose(messy, chunkSize)).toEqual(expected);
    });
  });

  it('adds no anomalies for the real sample file at any chunk size', async () => {
    const sample = await readFile('fixtures/sample.mp3');
    for (const chunkSize of [sample.length, 65536, 1000, 127, 13]) {
      expect(
        diagnose(sample, chunkSize).anomalies,
        `chunk ${chunkSize}`,
      ).toEqual([]);
    }
  });
});
