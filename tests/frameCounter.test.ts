import { open } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { InvalidMp3Error } from '../src/mp3/errors.js';
import {
  bufferSource,
  countFrames,
  fileHandleSource,
} from '../src/mp3/frameCounter.js';
import { frame, id3v1Tag, id3v2Tag, xingFrame } from './helpers/mp3Fixtures.js';

const count = (...parts: Buffer[]) =>
  countFrames(bufferSource(Buffer.concat(parts)));

describe('countFrames', () => {
  it('counts consecutive frames', async () => {
    expect(await count(frame(), frame(), frame())).toBe(3);
  });

  it('skips a leading ID3v2 tag', async () => {
    expect(await count(id3v2Tag(50), frame(), frame())).toBe(2);
  });

  it('ignores a trailing ID3v1 tag', async () => {
    expect(await count(frame(), frame(), id3v1Tag())).toBe(2);
  });

  it('does not count a truncated final frame', async () => {
    expect(await count(frame(), frame(), frame().subarray(0, 200))).toBe(2);
  });

  it('re-syncs past junk bytes between frames', async () => {
    expect(await count(frame(), Buffer.alloc(30, 0x11), frame())).toBe(2);
  });

  it('throws InvalidMp3Error when there are no frames', async () => {
    await expect(count(Buffer.from('definitely not an mp3'))).rejects.toThrow(
      InvalidMp3Error,
    );
    await expect(count(Buffer.alloc(0))).rejects.toThrow(InvalidMp3Error);
  });

  it('counts the sample file', async () => {
    const handle = await open('fixtures/sample.mp3', 'r');
    try {
      const frames = await countFrames(await fileHandleSource(handle));
      console.log('sample.mp3 frames:', frames);
      expect(frames).toBe(6089); // matches Xing header + macOS afinfo
    } finally {
      await handle.close();
    }
  });
});

describe('Xing/Info metadata frame', () => {
  it.each(['Xing', 'Info'] as const)(
    'does not count a leading %s frame',
    async (tag) => {
      expect(await count(xingFrame(tag), frame(), frame())).toBe(2);
    },
  );
});
