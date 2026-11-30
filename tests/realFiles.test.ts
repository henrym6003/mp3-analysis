import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { InvalidMp3Error } from '../src/mp3/errors.js';
import { parseFrameHeader } from '../src/mp3/header.js';
import { parseId3v2TagSize } from '../src/mp3/tags.js';
import { diagnose, streamCount } from './helpers/counting.js';
import { id3v1Tag } from './helpers/mp3Fixtures.js';
import { multipartBody, multipartHeaders } from './helpers/multipart.js';

/**
 * Tests against real MP3 files (see fixtures/README.md for where they come
 * from). Expected counts were checked against MediaInfo in full-parse mode:
 *   mediainfo --ParseSpeed=1 --Inform="Audio;%FrameCount%" <file>
 */

const fixture = (name: string) => readFile(`fixtures/${name}`);

const REAL_FILES = [
  {
    name: 'espressif-mono-44100hz.mp3',
    frames: 608,
    about: 'MPEG-1 mono, 44.1 kHz, ID3v2.4 tag + Info frame',
    id3: true,
    info: true,
  },
  {
    name: 'espressif-stereo-44100hz.mp3',
    frames: 608,
    about: 'MPEG-1 stereo, 44.1 kHz, ID3v2.4 tag + Info frame',
    id3: true,
    info: true,
  },
  {
    name: 'espressif-stereo-32000hz-slice.mp3',
    frames: 99,
    about:
      'MPEG-1 stereo, 32 kHz, ID3v2.4 tag, no Info frame (counted for real)',
    id3: true,
    info: false,
  },
  {
    name: 'sample.mp3',
    frames: 6089,
    about: 'the assessment sample: stereo, 44.1 kHz, VBR with an Info frame',
    id3: true,
    info: true,
  },
] as const;

/** Chunk sizes that are reasonable for files of this size. */
const CHUNK_SIZES = [Number.MAX_SAFE_INTEGER, 65536, 4096, 418, 13];

/** Removes a leading ID3v2 tag and the Xing/Info frame behind it, leaving only audio frames. */
function pureFrames(file: Buffer): Buffer {
  const tag = parseId3v2TagSize(file);
  const first = parseFrameHeader(file, tag);
  if (!first) throw new Error('fixture has no frame after its tag');
  return file.subarray(tag + first.frameLength);
}

describe.each(REAL_FILES)('real file: $name ($about)', (file) => {
  it(`counts ${file.frames} frames at every chunk size`, async () => {
    const data = await fixture(file.name);
    for (const chunkSize of CHUNK_SIZES) {
      expect(streamCount(data, chunkSize), `chunk ${chunkSize}`).toBe(
        file.frames,
      );
    }
  });

  it('reports nothing unusual about the file', async () => {
    const d = diagnose(await fixture(file.name));
    expect(d.anomalies).toEqual([]);
    expect(d.id3v2Bytes > 0).toBe(file.id3);
    expect(d.metadataFrameSkipped).toBe(file.info);
    expect(d.id3v1Present).toBe(false);
  });
});

describe('real file: byte-at-a-time', () => {
  it('counts the 32 kHz file the same one byte at a time', async () => {
    expect(
      streamCount(await fixture('espressif-stereo-32000hz-slice.mp3'), 1),
    ).toBe(99);
  });
});

describe('real file variants (stereo 44.1 kHz)', () => {
  const original = () => fixture('espressif-stereo-44100hz.mp3');

  it('counts the same without the ID3v2 tag', async () => {
    const data = (await original()).subarray(
      parseId3v2TagSize(await original()),
    );
    expect(streamCount(data)).toBe(608);
    expect(diagnose(data).id3v2Bytes).toBe(0);
  });

  it('counts the same with the tag and Info frame both removed (MediaInfo has to count)', async () => {
    const data = pureFrames(await original());
    expect(streamCount(data)).toBe(608);
    expect(diagnose(data).metadataFrameSkipped).toBe(false);
  });

  it('counts the same with an ID3v1 tag appended, and notices it', async () => {
    const data = Buffer.concat([await original(), id3v1Tag()]);
    expect(streamCount(data)).toBe(608);
    expect(diagnose(data).id3v1Present).toBe(true);
  });

  it('counts the same with 5000 junk bytes appended, and reports trailing junk', async () => {
    const data = Buffer.concat([await original(), Buffer.alloc(5000, 0x11)]);
    expect(streamCount(data)).toBe(608);
    expect(diagnose(data)).toMatchObject({
      anomalies: ['TRAILING_JUNK'],
      trailingJunkBytes: 5000,
    });
  });

  it('loses only the frames that were wiped out, and reports a re-sync', async () => {
    const data = Buffer.from(pureFrames(await original()));
    data.fill(0, 200 * 417 + 10, 202 * 417 + 60); // wipe roughly two frames
    expect(streamCount(data)).toBe(606); // MediaInfo agrees
    expect(diagnose(data).anomalies).toEqual(['RESYNC']);
  });

  it('counts only complete frames when the file is cut off mid-frame', async () => {
    // MediaInfo would also count the partial frame (100); we count 99 by design.
    const data = pureFrames(await original()).subarray(0, 100 * 417 + 50);
    expect(streamCount(data)).toBe(99);
    const d = diagnose(data);
    expect(d.anomalies).toEqual(['TRUNCATED_FINAL_FRAME']);
    expect(d.truncatedFinalFrameBytes).toBeGreaterThan(0);
    expect(d.truncatedFinalFrameBytes).toBeLessThan(418);
  });

  it('gives the same answers for every variant however the bytes are chunked', async () => {
    const data = Buffer.from(pureFrames(await original()));
    data.fill(0, 200 * 417 + 10, 202 * 417 + 60);
    const withJunk = Buffer.concat([data.subarray(0, 60_000), id3v1Tag()]);
    for (const chunkSize of [1, 13, 418, 4096]) {
      expect(streamCount(withJunk, chunkSize), `chunk ${chunkSize}`).toBe(
        streamCount(withJunk),
      );
      expect(diagnose(withJunk, chunkSize)).toEqual(diagnose(withJunk));
    }
  });
});

describe('real files joined together', () => {
  it('counts both when the same stereo file is joined twice (MediaInfo: 1216)', async () => {
    const stereo = pureFrames(await fixture('espressif-stereo-44100hz.mp3'));
    expect(streamCount(Buffer.concat([stereo, stereo]))).toBe(1216);
  });

  it('counts both when a mono file is followed by a stereo one (MediaInfo: 1216)', async () => {
    const mono = pureFrames(await fixture('espressif-mono-44100hz.mp3'));
    const stereo = pureFrames(await fixture('espressif-stereo-44100hz.mp3'));
    expect(streamCount(Buffer.concat([mono, stereo]))).toBe(1216);
  });

  it('counts a stream that changes sample rate part-way (44.1 kHz then 32 kHz; MediaInfo: 707)', async () => {
    const a = pureFrames(await fixture('espressif-stereo-44100hz.mp3'));
    const b = (await fixture('espressif-stereo-32000hz-slice.mp3')).subarray(
      209, // skip that file's ID3v2 tag
    );
    expect(streamCount(Buffer.concat([a, b]))).toBe(608 + 99);
  });

  it("counts a second file's own Info frame, because only a leading one is skipped", async () => {
    // Documents current behaviour. MediaInfo reports 608 here because it repeats
    // the first Info frame's count; the joined file really holds 1217 frames.
    const stereo = await fixture('espressif-stereo-44100hz.mp3');
    const d = diagnose(Buffer.concat([stereo, stereo]));
    expect(streamCount(Buffer.concat([stereo, stereo]))).toBe(608 + 608 + 1);
    expect(d.anomalies).toContain('RESYNC'); // the second ID3 tag is skipped as junk
  });
});

describe('valid MP3s we deliberately do not support, and non-MP3 data', () => {
  it('rejects an MPEG-2.5 file (8 kHz mono): out of scope, see README', async () => {
    const data = await fixture('espressif-mpeg2.5-8000hz-slice.mp3');
    expect(() => streamCount(data)).toThrow(InvalidMp3Error);
    // The ID3 tag is recognised, but none of the audio is MPEG-1.
    expect(diagnose(data).id3v2Bytes).toBeGreaterThan(0);
  });

  it('rejects a block of MPEG-2 audio that contains two chance MPEG-1-looking headers', async () => {
    // Regression: this 1200-byte slice of a real MPEG-2 file used to be counted
    // as 2 frames, because two header-like sequences happened to line up.
    const data = await fixture('mpeg2-slice-false-chain.bin');
    expect(() => streamCount(data)).toThrow(InvalidMp3Error);
    for (const chunkSize of [1, 13, 418, 4096]) {
      expect(() => streamCount(data, chunkSize), `chunk ${chunkSize}`).toThrow(
        InvalidMp3Error,
      );
    }
  });
});

describe('POST /file-upload with real files', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });
  afterAll(() => app.close());

  const upload = async (content: Buffer, filename: string) =>
    app.inject({
      method: 'POST',
      url: '/file-upload',
      headers: multipartHeaders,
      payload: multipartBody(content, filename),
    });

  it.each(REAL_FILES.filter((f) => f.name !== 'sample.mp3'))(
    'returns $frames frames for $name',
    async (file) => {
      const response = await upload(await fixture(file.name), file.name);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ frameCount: file.frames });
    },
  );

  it.each([
    'espressif-mpeg2.5-8000hz-slice.mp3',
    'mpeg2-slice-false-chain.bin',
  ])('answers 400 NOT_MP3 for %s', async (name) => {
    const response = await upload(await fixture(name), name);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'NOT_MP3' });
  });
});
