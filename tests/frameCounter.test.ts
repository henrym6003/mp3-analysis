import { open } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { InvalidMp3Error } from '../src/mp3/errors.js';
import {
  bufferSource,
  countFrames,
  fileHandleSource,
} from '../src/mp3/frameCounter.js';

/** A silent 128kbps/44.1kHz frame: valid header + zero padding to 417 bytes. */
function frame(): Buffer {
  const buffer = Buffer.alloc(417);
  buffer.set([0xff, 0xfb, 0x90, 0x00]);
  return buffer;
}

function id3v2Tag(bodySize: number): Buffer {
  const tag = Buffer.alloc(10 + bodySize);
  tag.write('ID3');
  tag[3] = 3; // version 2.3
  // syncsafe size (only valid for bodySize < 128 here)
  tag[9] = bodySize & 0x7f;
  return tag;
}

function id3v1Tag(): Buffer {
  const tag = Buffer.alloc(128);
  tag.write('TAG');
  return tag;
}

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
  function xingFrame(tag: 'Xing' | 'Info'): Buffer {
    const buffer = frame();
    buffer.write(tag, 4 + 32); // stereo: after 32 bytes of side info
    return buffer;
  }

  it.each(['Xing', 'Info'] as const)(
    'does not count a leading %s frame',
    async (tag) => {
      expect(await count(xingFrame(tag), frame(), frame())).toBe(2);
    },
  );
});
