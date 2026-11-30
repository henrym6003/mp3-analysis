import { Mp3FrameStreamCounter } from '../../src/mp3/streamingCounter.js';

/** Chunk sizes that straddle headers, frames and the 128-byte tail in awkward places. */
export const CHUNK_SIZES = [
  1, 2, 3, 5, 10, 127, 128, 129, 416, 417, 418, 1000, 65536,
];

/** Feeds `data` to a fresh counter in chunks of `chunkSize` bytes and returns the count. */
export function streamCount(
  data: Uint8Array,
  chunkSize = data.length || 1,
): number {
  const counter = new Mp3FrameStreamCounter();
  for (let i = 0; i < data.length; i += chunkSize) {
    counter.push(data.subarray(i, i + chunkSize));
  }
  return counter.finish();
}

/** Same, but returns the diagnostics (even if the file is rejected). */
export function diagnose(data: Uint8Array, chunkSize = data.length || 1) {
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
