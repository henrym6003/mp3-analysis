import { describe, expect, it } from 'vitest';
import { parseMaxUploadMb } from '../src/config.js';

describe('parseMaxUploadMb', () => {
  it.each([undefined, '', '   '])(
    'returns undefined (use the default) for %j',
    (raw) => {
      expect(parseMaxUploadMb(raw)).toBeUndefined();
    },
  );

  it.each([
    ['1', 1],
    ['200', 200],
    ['0.5', 0.5],
  ])('accepts %j', (raw, expected) => {
    expect(parseMaxUploadMb(raw)).toBe(expected);
  });

  it.each(['abc', '0', '-1', 'Infinity', 'NaN', '10MB'])(
    'rejects %j with a clear message',
    (raw) => {
      expect(() => parseMaxUploadMb(raw)).toThrow(
        `MAX_UPLOAD_MB must be a positive number (got "${raw}")`,
      );
    },
  );
});
